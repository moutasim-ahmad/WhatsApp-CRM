// ============================================================
// Public-API checkout payload → NormalizedCheckout. Pure.
//
// The contract for non-Shopify stores (WooCommerce, custom carts…):
//
//   POST /api/v1/checkouts
//   { "id": "cart_123",                 required, your stable cart id
//     "phone": "+447700900123",          E.164 recommended
//     "first_name": "Sam", "name": "Sam Lee", "email": "sam@x.com",
//     "marketing_consent": true,
//     "currency": "GBP", "total": 59.90,
//     "items": [{ "title": "Tee", "quantity": 2, "price": 29.95 }],
//     "checkout_url": "https://shop.example/cart/recover/abc",
//     "abandoned_at": "2026-12-15T10:00:00Z",   optional, default now
//     "completed": false }
// ============================================================

import type { NormalizedCheckout } from './checkout'

export type ParseResult = { ok: true; value: NormalizedCheckout } | { ok: false; error: string }

function s(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null
  const t = v.trim()
  return t ? t.slice(0, max) : null
}

export function parseApiCheckout(body: unknown, now: Date = new Date()): ParseResult {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { ok: false, error: 'Body must be a JSON object' }
  }
  const b = body as Record<string, unknown>

  const id = s(b.id, 200) ?? (typeof b.id === 'number' ? String(b.id) : null)
  if (!id) return { ok: false, error: "'id' is required" }

  const total = b.total === undefined ? 0 : Number(b.total)
  if (!Number.isFinite(total) || total < 0) return { ok: false, error: "'total' must be a positive number" }

  const url = s(b.checkout_url, 2000)
  if (url && !/^https:\/\//i.test(url)) {
    return { ok: false, error: "'checkout_url' must be an https URL" }
  }

  let abandoned_at = now
  if (b.abandoned_at !== undefined) {
    const d = new Date(String(b.abandoned_at))
    if (Number.isNaN(d.getTime())) return { ok: false, error: "'abandoned_at' must be an ISO date" }
    abandoned_at = d.getTime() > now.getTime() ? now : d
  }

  const itemsRaw = b.items === undefined ? [] : b.items
  if (!Array.isArray(itemsRaw)) return { ok: false, error: "'items' must be a list" }
  const line_items = itemsRaw.slice(0, 100).map((raw) => {
    const li = (typeof raw === 'object' && raw ? raw : {}) as Record<string, unknown>
    const q = Number(li.quantity ?? 1)
    const p = Number(li.price ?? 0)
    return {
      title: s(li.title, 200) ?? 'Item',
      quantity: Number.isFinite(q) && q > 0 ? Math.trunc(q) : 1,
      price: Number.isFinite(p) ? p : 0,
    }
  })

  const currency = s(b.currency, 8)?.toUpperCase() ?? null

  return {
    ok: true,
    value: {
      external_id: id,
      customer_name: s(b.name, 200),
      first_name: s(b.first_name, 100),
      email: s(b.email, 320),
      phone_raw: s(b.phone, 40),
      marketing_consent: b.marketing_consent === true,
      currency,
      total_price: Math.round(total * 100) / 100,
      line_items,
      recovery_url: url,
      abandoned_at,
      completed: b.completed === true,
    },
  }
}
