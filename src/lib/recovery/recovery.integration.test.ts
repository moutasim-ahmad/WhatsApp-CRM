// ============================================================
// Recovery integration test — real Postgres + PostgREST, mocked Meta.
//
// Skipped unless RECOVERY_IT_URL / RECOVERY_IT_SERVICE_JWT /
// RECOVERY_IT_ACCOUNT_ID point at a database with every migration
// applied (see docs/shopify-recovery.md, "Running the integration
// test"). It exercises the parts unit tests can't: the claim/lease
// function, the status-guarded writes, and the order-vs-send race.
// ============================================================

import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const sendMock = vi.fn()
vi.mock('@/lib/automations/meta-send', () => ({
  engineSendTemplate: (...args: unknown[]) => sendMock(...args),
}))

import { markRecovered, upsertCheckout } from './store'
import { processDueCheckouts } from './runner'
import { mapShopifyCheckout } from '@/lib/shopify/payloads'

const URL_ = process.env.RECOVERY_IT_URL
const JWT = process.env.RECOVERY_IT_SERVICE_JWT
const ACCOUNT = process.env.RECOVERY_IT_ACCOUNT_ID

describe.skipIf(!URL_ || !JWT || !ACCOUNT)('checkout recovery (integration)', () => {
  let db: SupabaseClient
  const accountId = ACCOUNT as string
  let ownerId: string

  const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString()

  const shopifyPayload = (token: string, over: Record<string, unknown> = {}) => ({
    token,
    email: `${token}@example.com`,
    phone: '+447700900' + String(100 + Math.floor(Math.random() * 800)),
    buyer_accepts_marketing: true,
    customer: { first_name: 'Sam', last_name: 'Lee' },
    currency: 'GBP',
    total_price: '59.90',
    line_items: [{ title: 'Tee', quantity: 2, price: '29.95' }],
    abandoned_checkout_url: `https://a.myshopify.com/r/${token}`,
    updated_at: minutesAgo(120),
    ...over,
  })

  const row = async (externalId: string) => {
    const { data, error } = await db
      .from('abandoned_checkouts')
      .select('*')
      .eq('account_id', accountId)
      .eq('external_id', externalId)
      .single()
    if (error) throw error
    return data as Record<string, unknown>
  }

  const ingest = async (token: string, over: Record<string, unknown> = {}) =>
    upsertCheckout(db, {
      accountId,
      source: 'shopify',
      checkout: mapShopifyCheckout(shopifyPayload(token, over))!,
    })

  beforeAll(async () => {
    db = createClient(URL_!, 'anon-key-unused', {
      global: {
        headers: { Authorization: `Bearer ${JWT}` },
        // Bare PostgREST serves at "/", supabase-js calls "/rest/v1/…".
        fetch: (input, init) => fetch(String(input).replace('/rest/v1/', '/'), init),
      },
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const { data: acct } = await db.from('accounts').select('owner_user_id').eq('id', accountId).single()
    ownerId = acct!.owner_user_id as string
    await db.from('whatsapp_config').upsert(
      {
        account_id: accountId,
        user_id: ownerId,
        phone_number_id: `it-${accountId.slice(0, 8)}`,
        access_token: 'unused-send-is-mocked',
        status: 'connected',
      },
      { onConflict: 'account_id' },
    )
  })

  beforeEach(async () => {
    sendMock.mockReset()
    sendMock.mockResolvedValue({ whatsapp_message_id: 'wamid.TEST' })
    await db.from('abandoned_checkouts').delete().eq('account_id', accountId)
    await db.from('checkout_recovery_settings').upsert({
      account_id: accountId,
      enabled: true,
      require_marketing_consent: true,
      min_cart_value: 0,
      steps: [
        {
          delay_minutes: 60,
          template_name: 'cart_one',
          language: 'en_US',
          params: ['{{first_name|there}}', '{{checkout_url}}'],
          button_params: { '0': '{{checkout_path}}' },
        },
        { delay_minutes: 1440, template_name: 'cart_two', language: 'en_US', params: ['{{total}}'] },
      ],
    })
  })

  it('ingests, sends the due step once, and schedules the next', async () => {
    expect(await ingest('tok-a')).toBe('created')
    const before = await row('tok-a')
    expect(before.status).toBe('pending')
    expect(before.phone).toMatch(/^\+44/)

    const first = await processDueCheckouts(db)
    expect(first).toMatchObject({ claimed: 1, sent: 1 })
    expect(sendMock).toHaveBeenCalledTimes(1)
    const call = sendMock.mock.calls[0][0]
    expect(call).toMatchObject({
      accountId,
      templateName: 'cart_one',
      language: 'en_US',
      params: ['Sam', 'https://a.myshopify.com/r/tok-a'],
      buttonParams: { 0: 'r/tok-a' },
    })
    expect(call.conversationId).toBeTruthy()

    const after = await row('tok-a')
    expect(after).toMatchObject({ status: 'contacted', next_step_index: 1, messages_sent: 1, lease_until: null })
    expect(after.contact_id).toBe(call.contactId)

    const { data: attempts } = await db.from('checkout_recovery_attempts').select('*').eq('checkout_id', after.id)
    expect(attempts).toHaveLength(1)
    expect(attempts![0]).toMatchObject({ status: 'sent', whatsapp_message_id: 'wamid.TEST' })

    // Step 2 is 24h out: nothing to do now.
    expect(await processDueCheckouts(db)).toMatchObject({ claimed: 0 })
  })

  it('an update before any message pushes the first follow-up back', async () => {
    await ingest('tok-b')
    expect(await ingest('tok-b', { updated_at: minutesAgo(5) })).toBe('rescheduled')
    expect(await processDueCheckouts(db)).toMatchObject({ claimed: 0 })
    expect(sendMock).not.toHaveBeenCalled()
  })

  it('an update mid-sequence refreshes details but keeps the schedule', async () => {
    await ingest('tok-c')
    await processDueCheckouts(db)
    const mid = await row('tok-c')
    expect(await ingest('tok-c', { total_price: '80.00', updated_at: minutesAgo(1) })).toBe('updated')
    const after = await row('tok-c')
    expect(Number(after.total_price)).toBe(80)
    expect(after.next_run_at).toBe(mid.next_run_at)
  })

  it('an order stops the sequence and records revenue', async () => {
    await ingest('tok-d')
    await processDueCheckouts(db)
    expect(
      await markRecovered(db, { accountId, source: 'shopify', externalId: 'tok-d', orderId: '1001', amount: 59.9 }),
    ).toBe(true)
    const r = await row('tok-d')
    expect(r).toMatchObject({ status: 'recovered', recovered_order_id: '1001', next_run_at: null })

    const { data: stats } = await db.rpc('checkout_recovery_stats', { p_account_id: accountId })
    expect(stats).toMatchObject({ recovered: 1, recovered_after_message: 1 })
    expect(Number(stats.recovered_value)).toBeCloseTo(59.9)

    // Later checkout updates must not resurrect it.
    expect(await ingest('tok-d')).toBe('ignored_recovered')
  })

  it('an order landing mid-send is not overwritten', async () => {
    await ingest('tok-e')
    sendMock.mockImplementation(async () => {
      await markRecovered(db, { accountId, source: 'shopify', externalId: 'tok-e', orderId: '2002', amount: 10 })
      return { whatsapp_message_id: 'wamid.RACE' }
    })
    await processDueCheckouts(db)
    expect((await row('tok-e')).status).toBe('recovered')
  })

  it('skips shoppers without consent and never calls Meta', async () => {
    expect(await ingest('tok-f', { buyer_accepts_marketing: false })).toBe('created')
    expect(await row('tok-f')).toMatchObject({ status: 'skipped', skip_reason: 'no_consent', next_run_at: null })
    await processDueCheckouts(db)
    expect(sendMock).not.toHaveBeenCalled()
  })

  it('a failed send is logged and the sequence moves on instead of retrying', async () => {
    sendMock.mockRejectedValue(new Error('(#132001) Template name does not exist'))
    await ingest('tok-g')
    expect(await processDueCheckouts(db)).toMatchObject({ failed: 1 })
    const r = await row('tok-g')
    expect(r).toMatchObject({ status: 'pending', next_step_index: 1, messages_sent: 0 })
    expect(String(r.last_error)).toContain('132001')
    const { data: attempts } = await db.from('checkout_recovery_attempts').select('status').eq('checkout_id', r.id)
    expect(attempts).toEqual([{ status: 'failed' }])
  })

  it('honours an opt-out tag on the contact', async () => {
    await ingest('tok-h')
    const phone = String((await row('tok-h')).phone).slice(1)
    const { data: contact } = await db
      .from('contacts')
      .insert({ account_id: accountId, user_id: ownerId, phone, name: 'Opted Out' })
      .select('id')
      .single()
    const { data: tag } = await db
      .from('tags')
      .insert({ account_id: accountId, user_id: ownerId, name: 'Opt-Out' })
      .select('id')
      .single()
    await db.from('contact_tags').insert({ contact_id: contact!.id, tag_id: tag!.id })

    await processDueCheckouts(db)
    expect(sendMock).not.toHaveBeenCalled()
    expect(await row('tok-h')).toMatchObject({ status: 'skipped', skip_reason: 'opted_out' })
  })

  it('switching recovery off settles due checkouts without sending', async () => {
    await ingest('tok-i')
    await db.from('checkout_recovery_settings').update({ enabled: false }).eq('account_id', accountId)
    await processDueCheckouts(db)
    expect(sendMock).not.toHaveBeenCalled()
    expect(await row('tok-i')).toMatchObject({ status: 'skipped', skip_reason: 'recovery_disabled' })
  })
})
