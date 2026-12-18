import { createHmac } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const upsertCheckout = vi.fn()
const markRecovered = vi.fn()
vi.mock('@/lib/recovery/store', () => ({
  upsertCheckout: (...a: unknown[]) => upsertCheckout(...a),
  markRecovered: (...a: unknown[]) => markRecovered(...a),
}))

// Minimal chainable fake: every query resolves to `storeRow` for
// maybeSingle(), and records update/delete calls.
let storeRow: Record<string, unknown> | null = null
let credRow: Record<string, unknown> | null = null
const writes: { table: string; op: string; value?: unknown }[] = []
function chain(table: string) {
  const q: Record<string, unknown> = {}
  const self = () => q
  for (const m of ['select', 'eq', 'in', 'ilike']) q[m] = vi.fn(self)
  q.update = vi.fn((value: unknown) => (writes.push({ table, op: 'update', value }), q))
  q.delete = vi.fn(() => (writes.push({ table, op: 'delete' }), q))
  q.maybeSingle = vi.fn(async () => ({
    data: table === 'shopify_app_credentials' ? credRow : storeRow,
    error: null,
  }))
  q.then = (r: (v: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(r)
  return q
}
vi.mock('@/lib/automations/admin-client', () => ({
  supabaseAdmin: () => ({ from: (t: string) => chain(t) }),
}))

import { POST } from './route'
import { encrypt } from '@/lib/whatsapp/encryption'

const SECRET = 'shpss_route_test'

function req(topic: string, body: unknown, opts: { sign?: string; shop?: string } = {}) {
  const raw = JSON.stringify(body)
  const sig = opts.sign ?? createHmac('sha256', SECRET).update(raw).digest('base64')
  return new Request('https://crm.test/api/shopify/webhooks', {
    method: 'POST',
    body: raw,
    headers: {
      'x-shopify-hmac-sha256': sig,
      'x-shopify-topic': topic,
      'x-shopify-shop-domain': opts.shop ?? 'acme.myshopify.com',
    },
  })
}

beforeEach(() => {
  process.env.SHOPIFY_API_KEY = 'key'
  process.env.SHOPIFY_API_SECRET = SECRET
  process.env.NEXT_PUBLIC_SITE_URL = 'https://crm.test'
  process.env.ENCRYPTION_KEY = 'ab'.repeat(32)
  storeRow = { id: 'store-1', account_id: 'acct-1', status: 'active' }
  credRow = null
  writes.length = 0
  upsertCheckout.mockReset().mockResolvedValue('created')
  markRecovered.mockReset().mockResolvedValue(true)
})
afterEach(() => {
  delete process.env.SHOPIFY_API_KEY
  delete process.env.SHOPIFY_API_SECRET
})

describe('POST /api/shopify/webhooks', () => {
  it('rejects a bad signature before touching anything', async () => {
    const res = await POST(req('checkouts/create', { token: 't' }, { sign: 'nope' }))
    expect(res.status).toBe(401)
    expect(upsertCheckout).not.toHaveBeenCalled()
  })

  it('ingests a checkout for the store\'s account, not the payload\'s', async () => {
    const res = await POST(req('checkouts/update', { token: 'tok', account_id: 'attacker' }))
    expect(res.status).toBe(200)
    expect(upsertCheckout).toHaveBeenCalledTimes(1)
    expect(upsertCheckout.mock.calls[0][1]).toMatchObject({
      accountId: 'acct-1',
      source: 'shopify',
      storeId: 'store-1',
      checkout: { external_id: 'tok' },
    })
  })

  it('marks the checkout recovered on orders/create', async () => {
    await POST(req('orders/create', { id: 77, checkout_token: 'tok', total_price: '12.50' }))
    expect(markRecovered).toHaveBeenCalledWith(expect.anything(), {
      accountId: 'acct-1',
      source: 'shopify',
      externalId: 'tok',
      orderId: '77',
      amount: 12.5,
    })
  })

  it('ignores events for a store that is not connected', async () => {
    storeRow = { id: 'store-1', account_id: 'acct-1', status: 'uninstalled' }
    const res = await POST(req('checkouts/create', { token: 'tok' }))
    expect(res.status).toBe(200)
    expect(upsertCheckout).not.toHaveBeenCalled()
  })

  it('wipes the token on app/uninstalled', async () => {
    await POST(req('app/uninstalled', {}))
    const tokenWipe = writes.find((w) => w.table === 'shopify_stores' && w.op === 'update')
    expect(tokenWipe?.value).toMatchObject({ status: 'uninstalled', access_token: null })
  })

  it('deletes shop data on shop/redact', async () => {
    await POST(req('shop/redact', { shop_domain: 'acme.myshopify.com' }))
    expect(writes.filter((w) => w.op === 'delete').map((w) => w.table)).toEqual([
      'abandoned_checkouts',
      'shopify_stores',
    ])
  })

  it('returns 503 when the deployment has no Shopify app configured', async () => {
    delete process.env.SHOPIFY_API_SECRET
    const res = await POST(req('checkouts/create', { token: 't' }))
    expect(res.status).toBe(503)
  })

  describe('per-client custom app', () => {
    const CLIENT_SECRET = 'shpss_client_app'
    function signed(body: unknown, secret: string) {
      return createHmac('sha256', secret).update(JSON.stringify(body)).digest('base64')
    }

    beforeEach(() => {
      credRow = { account_id: 'acct-1', client_id: 'client-id', client_secret: encrypt(CLIENT_SECRET) }
    })

    it('verifies with the secret of the app registered for the shop', async () => {
      const body = { token: 'tok' }
      const res = await POST(req('checkouts/create', body, { sign: signed(body, CLIENT_SECRET) }))
      expect(res.status).toBe(200)
      expect(upsertCheckout).toHaveBeenCalledTimes(1)
    })

    it('never falls back to the shared env secret for that shop', async () => {
      const res = await POST(req('checkouts/create', { token: 'tok' })) // signed with env SECRET
      expect(res.status).toBe(401)
      expect(upsertCheckout).not.toHaveBeenCalled()
    })

    it('works with no env app configured at all', async () => {
      delete process.env.SHOPIFY_API_KEY
      delete process.env.SHOPIFY_API_SECRET
      const body = { token: 'tok' }
      const res = await POST(req('checkouts/create', body, { sign: signed(body, CLIENT_SECRET) }))
      expect(res.status).toBe(200)
    })
  })
})
