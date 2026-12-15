import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  normalizeShopDomain,
  isValidShopDomain,
  signState,
  verifyState,
  verifyOAuthQuery,
  verifyWebhookHmac,
  STATE_TTL_MS,
} from './security'
import { mapShopifyCheckout, mapShopifyOrder } from './payloads'
import { authorizeUrl } from './admin-api'

const SECRET = 'shpss_test_secret'

describe('shop domains', () => {
  it('normalises common inputs', () => {
    expect(normalizeShopDomain('My-Store')).toBe('my-store.myshopify.com')
    expect(normalizeShopDomain('https://my-store.myshopify.com/admin/orders')).toBe('my-store.myshopify.com')
  })
  it('refuses anything that is not *.myshopify.com', () => {
    expect(normalizeShopDomain('evil.com')).toBeNull()
    expect(normalizeShopDomain('my-store.myshopify.com.evil.com')).toBeNull()
    expect(normalizeShopDomain('a@b.myshopify.com')).toBeNull()
    expect(isValidShopDomain('x.myshopify.com/../')).toBe(false)
  })
  it('authorizeUrl refuses an invalid shop', () => {
    const cfg = { apiKey: 'k', apiSecret: 's', scopes: 'read_orders', apiVersion: '2026-10', appUrl: 'https://crm.x' }
    expect(() => authorizeUrl(cfg, 'evil.com', 'st')).toThrow()
    const u = new URL(authorizeUrl(cfg, 'a.myshopify.com', 'st'))
    expect(u.host).toBe('a.myshopify.com')
    expect(u.searchParams.get('redirect_uri')).toBe('https://crm.x/api/shopify/callback')
  })
})

describe('webhook HMAC', () => {
  const body = '{"id":1}'
  const good = createHmac('sha256', SECRET).update(body).digest('base64')
  it('accepts a correct signature', () => {
    expect(verifyWebhookHmac(body, good, SECRET)).toBe(true)
  })
  it('rejects tampered bodies, wrong secrets, and missing headers', () => {
    expect(verifyWebhookHmac('{"id":2}', good, SECRET)).toBe(false)
    expect(verifyWebhookHmac(body, good, 'other')).toBe(false)
    expect(verifyWebhookHmac(body, null, SECRET)).toBe(false)
    expect(verifyWebhookHmac(body, good, '')).toBe(false)
  })
})

describe('OAuth query HMAC', () => {
  it('verifies Shopify-style sorted query signing', () => {
    const p = new URLSearchParams({ shop: 'a.myshopify.com', code: 'c', timestamp: '1', state: 'z' })
    const msg = 'code=c&shop=a.myshopify.com&state=z&timestamp=1'
    p.set('hmac', createHmac('sha256', SECRET).update(msg).digest('hex'))
    expect(verifyOAuthQuery(p, SECRET)).toBe(true)
    p.set('shop', 'b.myshopify.com')
    expect(verifyOAuthQuery(p, SECRET)).toBe(false)
  })
})

describe('OAuth state', () => {
  const input = { accountId: 'acc', userId: 'usr', shop: 'a.myshopify.com' }
  it('round-trips', () => {
    const { state, nonce } = signState(input, SECRET, 1000)
    expect(verifyState(state, SECRET, 2000)).toEqual({ ...input, nonce })
  })
  it('expires', () => {
    const { state } = signState(input, SECRET, 1000)
    expect(verifyState(state, SECRET, 1000 + STATE_TTL_MS + 1)).toBeNull()
  })
  it('rejects forgery and tampering', () => {
    const { state } = signState(input, SECRET, 1000)
    expect(verifyState(state, 'other', 2000)).toBeNull()
    const [body, sig] = state.split('.')
    const forged = Buffer.from(
      JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url').toString()), a: 'victim' }),
    ).toString('base64url')
    expect(verifyState(`${forged}.${sig}`, SECRET, 2000)).toBeNull()
    expect(verifyState('garbage', SECRET, 2000)).toBeNull()
  })
})

describe('mapShopifyCheckout', () => {
  const payload = {
    id: 123,
    token: 'tok_abc',
    email: 'sam@example.com',
    phone: null,
    buyer_accepts_marketing: false,
    customer: {
      first_name: 'Sam',
      last_name: 'Lee',
      phone: '+447700900999',
      sms_marketing_consent: { state: 'subscribed' },
    },
    shipping_address: { phone: '+447700900123', first_name: 'S' },
    currency: 'GBP',
    presentment_currency: 'EUR',
    total_price: '59.90',
    line_items: [{ title: 'Tee', quantity: 2, price: '29.95' }],
    abandoned_checkout_url: 'https://a.myshopify.com/r/tok_abc',
    updated_at: '2026-12-15T10:00:00Z',
    completed_at: null,
  }
  it('maps the fields we use', () => {
    const c = mapShopifyCheckout(payload)!
    expect(c.external_id).toBe('tok_abc')
    expect(c.phone_raw).toBe('+447700900123') // shipping before customer
    expect(c.first_name).toBe('Sam')
    expect(c.customer_name).toBe('Sam Lee')
    expect(c.marketing_consent).toBe(true) // via SMS consent
    expect(c.currency).toBe('EUR') // what the shopper saw
    expect(c.total_price).toBe(59.9)
    expect(c.line_items).toEqual([{ title: 'Tee', quantity: 2, price: 29.95 }])
    expect(c.abandoned_at.toISOString()).toBe('2026-12-15T10:00:00.000Z')
    expect(c.completed).toBe(false)
  })
  it('detects completion and missing consent', () => {
    const c = mapShopifyCheckout({
      ...payload,
      completed_at: '2026-12-15T11:00:00Z',
      customer: { sms_marketing_consent: { state: 'unsubscribed' } },
    })!
    expect(c.completed).toBe(true)
    expect(c.marketing_consent).toBe(false)
  })
  it('returns null without an id', () => {
    expect(mapShopifyCheckout({})).toBeNull()
    expect(mapShopifyCheckout('nope')).toBeNull()
  })
})

describe('mapShopifyOrder', () => {
  it('extracts the checkout link', () => {
    expect(mapShopifyOrder({ id: 9, checkout_token: 'tok_abc', total_price: '59.90', currency: 'GBP' })).toEqual({
      order_id: '9',
      checkout_token: 'tok_abc',
      total_price: 59.9,
      currency: 'GBP',
    })
  })
})
