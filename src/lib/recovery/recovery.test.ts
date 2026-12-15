import { describe, expect, it } from 'vitest'
import { validateSettings, settingsFromRow, DEFAULT_SETTINGS } from './settings'
import {
  normalizeRecoveryPhone,
  skipReasonFor,
  stepDueAt,
  isStale,
  FALLBACK_FIRST_DELAY_MINUTES,
} from './checkout'
import { renderParam, renderParams, formatMoney } from './variables'
import { parseApiCheckout } from './api-input'
import { decide, type CheckoutRow } from './runner'
import type { RecoverySettings } from './settings'

const step = (delay: number, name = 'cart_reminder') => ({
  delay_minutes: delay,
  template_name: name,
  language: 'en_US',
  params: ['{{first_name|there}}', '{{checkout_url}}'],
})

describe('validateSettings', () => {
  it('accepts a valid sequence', () => {
    const r = validateSettings({ enabled: true, steps: [step(60), step(1440)] })
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.value.require_marketing_consent).toBe(true)
      expect(r.value.steps).toHaveLength(2)
    }
  })
  it('refuses enabling with no steps', () => {
    expect(validateSettings({ enabled: true, steps: [] }).ok).toBe(false)
  })
  it('refuses non-increasing delays', () => {
    expect(validateSettings({ steps: [step(120), step(60)] }).ok).toBe(false)
    expect(validateSettings({ steps: [step(60), step(60)] }).ok).toBe(false)
  })
  it('refuses delays under 15 minutes and over 30 days', () => {
    expect(validateSettings({ steps: [step(5)] }).ok).toBe(false)
    expect(validateSettings({ steps: [step(31 * 24 * 60)] }).ok).toBe(false)
  })
  it('refuses bad template names, languages and blank params', () => {
    expect(validateSettings({ steps: [{ ...step(60), template_name: 'Bad Name' }] }).ok).toBe(false)
    expect(validateSettings({ steps: [{ ...step(60), language: 'english' }] }).ok).toBe(false)
    expect(validateSettings({ steps: [{ ...step(60), params: ['  '] }] }).ok).toBe(false)
  })
  it('caps the sequence length', () => {
    const steps = [60, 120, 180, 240, 300, 360].map((d) => step(d))
    expect(validateSettings({ steps }).ok).toBe(false)
  })
  it('normalises the default country code', () => {
    const r = validateSettings({ default_country_code: '+44' })
    expect(r.ok && r.value.default_country_code).toBe('44')
    expect(validateSettings({ default_country_code: '0x' }).ok).toBe(false)
  })
  it('keeps button and header values, drops blank buttons, rejects bad indexes', () => {
    const r = validateSettings({
      steps: [{ ...step(60), header_text: '{{store_name}}', button_params: { '0': '{{checkout_path}}', '1': ' ' } }],
    })
    expect(r.ok && r.value.steps[0]).toMatchObject({
      header_text: '{{store_name}}',
      button_params: { '0': '{{checkout_path}}' },
    })
    expect(validateSettings({ steps: [{ ...step(60), button_params: { x: 'a' } }] }).ok).toBe(false)
  })
  it('settingsFromRow degrades to disabled on a bad row instead of throwing', () => {
    expect(settingsFromRow(null)).toEqual(DEFAULT_SETTINGS)
    const s = settingsFromRow({ enabled: true, steps: [{ nope: 1 }] })
    expect(s.enabled).toBe(false)
  })
})

describe('normalizeRecoveryPhone', () => {
  it('accepts E.164 with formatting noise', () => {
    expect(normalizeRecoveryPhone('+44 7700 900-123', null)).toBe('447700900123')
    expect(normalizeRecoveryPhone('0044 7700 900123', null)).toBe('447700900123')
  })
  it('never guesses a country without a default', () => {
    expect(normalizeRecoveryPhone('07700 900123', null)).toBeNull()
  })
  it('uses the default country code and drops the trunk zero', () => {
    expect(normalizeRecoveryPhone('07700 900123', '44')).toBe('447700900123')
  })
  it('rejects junk', () => {
    expect(normalizeRecoveryPhone('+44abc', null)).toBeNull()
    expect(normalizeRecoveryPhone('', '44')).toBeNull()
    expect(normalizeRecoveryPhone(null, '44')).toBeNull()
  })
})

describe('skipReasonFor', () => {
  const settings = { require_marketing_consent: true, min_cart_value: 20, default_country_code: null }
  const base = {
    phone_raw: '+447700900123',
    marketing_consent: true,
    total_price: 50,
    recovery_url: 'https://x.myshopify.com/r',
  }
  it('passes an eligible checkout', () => {
    expect(skipReasonFor(base, settings)).toBeNull()
  })
  it('reports each blocking reason', () => {
    expect(skipReasonFor({ ...base, phone_raw: null }, settings)).toBe('no_phone')
    expect(skipReasonFor({ ...base, phone_raw: '0770' }, settings)).toBe('invalid_phone')
    expect(skipReasonFor({ ...base, marketing_consent: false }, settings)).toBe('no_consent')
    expect(skipReasonFor({ ...base, total_price: 5 }, settings)).toBe('below_minimum')
    expect(skipReasonFor({ ...base, recovery_url: null }, settings)).toBe('no_recovery_url')
  })
  it('ignores consent when the merchant turned the rule off', () => {
    expect(
      skipReasonFor({ ...base, marketing_consent: false }, { ...settings, require_marketing_consent: false }),
    ).toBeNull()
  })
})

describe('scheduling', () => {
  const t0 = new Date('2026-12-15T10:00:00Z')
  it('delays are cumulative from abandonment', () => {
    const steps = [step(60), step(1440)]
    expect(stepDueAt(t0, steps, 0)?.toISOString()).toBe('2026-12-15T11:00:00.000Z')
    expect(stepDueAt(t0, steps, 1)?.toISOString()).toBe('2026-12-16T10:00:00.000Z')
    expect(stepDueAt(t0, steps, 2)).toBeNull()
  })
  it('falls back to a first delay when no sequence exists yet', () => {
    expect(stepDueAt(t0, [], 0)?.getTime()).toBe(t0.getTime() + FALLBACK_FIRST_DELAY_MINUTES * 60_000)
    expect(stepDueAt(t0, [], 1)).toBeNull()
  })
  it('isStale after 24h late', () => {
    expect(isStale(t0, new Date(t0.getTime() + 23 * 3600_000))).toBe(false)
    expect(isStale(t0, new Date(t0.getTime() + 25 * 3600_000))).toBe(true)
  })
})

describe('variables', () => {
  const src = {
    first_name: 'Sam',
    customer_name: 'Sam Lee',
    total_price: 59.9,
    currency: 'GBP',
    line_items: [
      { title: 'Tee', quantity: 2, price: 10 },
      { title: 'Cap', quantity: 1, price: 5 },
      { title: 'Sock', quantity: 1, price: 2 },
      { title: 'Bag', quantity: 1, price: 30 },
    ],
    recovery_url: 'https://s.myshopify.com/r/abc',
    store_name: 'Acme',
  }
  it('substitutes known variables', () => {
    expect(renderParam('Hi {{first_name}}', src)).toBe('Hi Sam')
    expect(renderParam('{{checkout_url}}', src)).toBe('https://s.myshopify.com/r/abc')
    expect(renderParam('{{total}}', src)).toBe('£59.90')
    expect(renderParam('{{item_count}}', src)).toBe('5')
    expect(renderParam('{{items}}', src)).toBe('Tee x2, Cap, Sock +1 more')
    expect(renderParam('{{store_name}}', src)).toBe('Acme')
  })
  it('checkout_path is the URL suffix for a dynamic URL button', () => {
    expect(renderParam('{{checkout_path}}', { ...src, recovery_url: 'https://s.myshopify.com/123/checkouts/ac/abc/recover?key=k' }))
      .toBe('123/checkouts/ac/abc/recover?key=k')
    expect(renderParam('{{checkout_path}}', { ...src, recovery_url: 'not a url' })).toBe('-')
  })
  it('uses the fallback for empty values, and never emits an empty param', () => {
    const empty = { ...src, first_name: null }
    expect(renderParam('{{first_name|there}}', empty)).toBe('there')
    expect(renderParam('{{first_name}}', empty)).toBe('-')
    expect(renderParam('{{unknown_var}}', src)).toBe('-')
  })
  it('strips characters Meta rejects in parameters', () => {
    expect(renderParam('a\nb\tc     d', src)).toBe('a b c   d')
  })
  it('renders params in order', () => {
    expect(renderParams(['{{first_name}}', '{{store_name}}'], src)).toEqual(['Sam', 'Acme'])
  })
  it('formatMoney tolerates unknown currencies', () => {
    expect(formatMoney(10, null)).toBe('10.00')
    expect(formatMoney(10, 'usd')).toBe('10.00 usd')
  })
})

describe('parseApiCheckout', () => {
  const now = new Date('2026-12-15T10:00:00Z')
  it('parses a full payload', () => {
    const r = parseApiCheckout(
      {
        id: 'cart_1',
        phone: '+447700900123',
        first_name: 'Sam',
        marketing_consent: true,
        currency: 'gbp',
        total: '59.9',
        items: [{ title: 'Tee', quantity: 2, price: 29.95 }],
        checkout_url: 'https://shop.example/r/1',
        abandoned_at: '2026-12-15T09:00:00Z',
      },
      now,
    )
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.value.currency).toBe('GBP')
      expect(r.value.total_price).toBe(59.9)
      expect(r.value.abandoned_at.toISOString()).toBe('2026-12-15T09:00:00.000Z')
    }
  })
  it('rejects missing id, non-https urls and bad totals', () => {
    expect(parseApiCheckout({}, now).ok).toBe(false)
    expect(parseApiCheckout({ id: 'x', checkout_url: 'http://a' }, now).ok).toBe(false)
    expect(parseApiCheckout({ id: 'x', total: -1 }, now).ok).toBe(false)
    expect(parseApiCheckout([], now).ok).toBe(false)
  })
  it('clamps a future abandoned_at to now', () => {
    const r = parseApiCheckout({ id: 'x', abandoned_at: '2030-01-01T00:00:00Z' }, now)
    expect(r.ok && r.value.abandoned_at.getTime()).toBe(now.getTime())
  })
})

describe('runner decide', () => {
  const settings: RecoverySettings = {
    enabled: true,
    require_marketing_consent: true,
    min_cart_value: 0,
    default_country_code: null,
    steps: [step(60), step(1440)],
  }
  const row: CheckoutRow = {
    id: 'c1',
    account_id: 'a1',
    store_id: null,
    customer_name: 'Sam',
    first_name: 'Sam',
    phone: '+447700900123',
    marketing_consent: true,
    currency: 'GBP',
    total_price: '50.00',
    line_items: [],
    recovery_url: 'https://x/r',
    status: 'pending',
    next_step_index: 0,
    messages_sent: 0,
    abandoned_at: '2026-12-15T10:00:00Z',
  }
  const at = (iso: string) => new Date(iso)

  it('sends a due step', () => {
    expect(decide(row, settings, at('2026-12-15T11:05:00Z'))).toEqual({
      kind: 'send',
      stepIndex: 0,
      digits: '447700900123',
    })
  })
  it('reschedules when the merchant lengthened the delay', () => {
    const d = decide(row, settings, at('2026-12-15T10:30:00Z'))
    expect(d.kind).toBe('reschedule')
  })
  it('finishes when recovery was switched off', () => {
    expect(decide(row, { ...settings, enabled: false }, at('2026-12-15T11:05:00Z'))).toMatchObject({
      kind: 'finish',
      status: 'skipped',
      reason: 'recovery_disabled',
    })
    expect(
      decide({ ...row, messages_sent: 1 }, { ...settings, enabled: false }, at('2026-12-15T11:05:00Z')),
    ).toMatchObject({ status: 'exhausted' })
  })
  it('finishes when the sequence is over', () => {
    expect(decide({ ...row, next_step_index: 2, messages_sent: 2 }, settings, at('2026-12-20T00:00:00Z')))
      .toMatchObject({ kind: 'finish', status: 'exhausted', reason: 'sequence_complete' })
  })
  it('skips a step more than a day late', () => {
    expect(decide(row, settings, at('2026-12-16T12:00:00Z')).kind).toBe('skip_step')
  })
  it('re-checks consent at send time', () => {
    expect(decide({ ...row, marketing_consent: false }, settings, at('2026-12-15T11:05:00Z'))).toMatchObject({
      kind: 'finish',
      reason: 'no_consent',
    })
  })
})

import { templateSlots, defaultStepValues } from './template-slots'

describe('templateSlots', () => {
  it('finds body, header and dynamic button slots', () => {
    const slots = templateSlots({
      body_text: 'Hi {{1}}, your {{2}} is waiting',
      header_type: 'text',
      header_content: '{{1}} misses you',
      buttons: [
        { type: 'URL', text: 'Complete order', url: 'https://shop.example/{{1}}' },
        { type: 'URL', text: 'Static', url: 'https://shop.example/help' },
        { type: 'COPY_CODE', text: 'Copy code', example: 'SAVE10' },
      ],
    } as never)
    expect(slots.body).toEqual(['1', '2'])
    expect(slots.headerVariable).toBe(true)
    expect(slots.buttons.map((b) => [b.index, b.kind])).toEqual([
      [0, 'url'],
      [2, 'copy_code'],
    ])
    const d = defaultStepValues(slots)
    expect(d.params).toEqual(['{{first_name|there}}', '{{items}}'])
    expect(d.button_params).toEqual({ '0': '{{checkout_path}}' })
    expect(d.header_text).toBe('{{store_name}}')
  })
  it('puts the link in the last body slot when there is no URL button', () => {
    const d = defaultStepValues(templateSlots({ body_text: 'Hi {{1}} {{2}}', buttons: null } as never))
    expect(d.params).toEqual(['{{first_name|there}}', '{{checkout_url}}'])
  })
})
