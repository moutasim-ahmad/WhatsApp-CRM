// ============================================================
// Shopify webhook payload → normalised shapes. Pure.
//
// Shopify's checkout payload has the phone in up to five places
// depending on theme, checkout settings and whether the shopper is
// logged in; we take the first non-empty one in order of how likely it
// is to be a number the shopper actually reads WhatsApp on.
//
// Consent: Shopify has no WhatsApp consent. We treat SMS marketing
// consent (closest channel) or the checkout's "accepts marketing" box
// as consent. Whether that is enough in a merchant's jurisdiction is
// the merchant's call — which is why `require_marketing_consent` is a
// setting, defaulted ON.
// ============================================================

import type { CheckoutLineItem, NormalizedCheckout } from '@/lib/recovery/checkout'

type Json = Record<string, unknown>

function obj(v: unknown): Json {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : {}
}

function str(v: unknown): string | null {
  if (typeof v === 'string') {
    const t = v.trim()
    return t ? t : null
  }
  if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  return null
}

function num(v: unknown): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0
}

function date(v: unknown, fallback: Date): Date {
  const s = str(v)
  if (!s) return fallback
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? fallback : d
}

function lineItems(v: unknown): CheckoutLineItem[] {
  if (!Array.isArray(v)) return []
  return v.slice(0, 100).map((raw) => {
    const li = obj(raw)
    return {
      title: (str(li.title) ?? str(li.name) ?? 'Item').slice(0, 200),
      quantity: Math.max(0, Math.trunc(num(li.quantity))),
      price: num(li.price),
    }
  })
}

const SUBSCRIBED = new Set(['subscribed', 'pending'])

export function mapShopifyCheckout(payload: unknown, now: Date = new Date()): NormalizedCheckout | null {
  const p = obj(payload)
  // `token` is stable for the life of the checkout and is what an order
  // later references as `checkout_token`; fall back to the numeric id.
  const external_id = str(p.token) ?? str(p.id)
  if (!external_id) return null

  const customer = obj(p.customer)
  const shipping = obj(p.shipping_address)
  const billing = obj(p.billing_address)

  const phone_raw =
    str(p.sms_marketing_phone) ??
    str(p.phone) ??
    str(shipping.phone) ??
    str(customer.phone) ??
    str(billing.phone)

  const first_name =
    str(customer.first_name) ?? str(shipping.first_name) ?? str(billing.first_name)
  const last_name = str(customer.last_name) ?? str(shipping.last_name) ?? str(billing.last_name)
  const customer_name =
    [first_name, last_name].filter(Boolean).join(' ') || str(shipping.name) || null

  const smsConsent = str(obj(customer.sms_marketing_consent).state)
  const marketing_consent =
    p.buyer_accepts_sms_marketing === true ||
    p.buyer_accepts_marketing === true ||
    (smsConsent !== null && SUBSCRIBED.has(smsConsent.toLowerCase()))

  return {
    external_id,
    customer_name,
    first_name,
    email: str(p.email) ?? str(customer.email),
    phone_raw,
    marketing_consent,
    currency: str(p.presentment_currency) ?? str(p.currency),
    total_price: num(p.total_price),
    line_items: lineItems(p.line_items),
    recovery_url: str(p.abandoned_checkout_url),
    abandoned_at: date(p.updated_at ?? p.created_at, now),
    completed: str(p.completed_at) !== null,
  }
}

export interface NormalizedOrder {
  order_id: string
  checkout_token: string | null
  total_price: number
  currency: string | null
}

export function mapShopifyOrder(payload: unknown): NormalizedOrder | null {
  const p = obj(payload)
  const order_id = str(p.id)
  if (!order_id) return null
  return {
    order_id,
    checkout_token: str(p.checkout_token),
    total_price: num(p.total_price),
    currency: str(p.presentment_currency) ?? str(p.currency),
  }
}
