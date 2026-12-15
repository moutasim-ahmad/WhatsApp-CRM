// ============================================================
// Normalised checkout + eligibility + scheduling. Pure, no I/O.
//
// Both ingestion paths (Shopify webhooks, POST /api/v1/checkouts)
// reduce their payloads to `NormalizedCheckout` first, so everything
// downstream — eligibility, scheduling, message rendering — has one
// shape to reason about.
// ============================================================

import { isValidE164 } from '@/lib/whatsapp/phone-utils'
import type { RecoverySettings } from './settings'

export interface CheckoutLineItem {
  title: string
  quantity: number
  price: number
}

export interface NormalizedCheckout {
  external_id: string
  customer_name: string | null
  first_name: string | null
  email: string | null
  /** As received; normalise with `normalizeRecoveryPhone` before sending. */
  phone_raw: string | null
  marketing_consent: boolean
  currency: string | null
  total_price: number
  line_items: CheckoutLineItem[]
  recovery_url: string | null
  /** When the shopper last touched the checkout. */
  abandoned_at: Date
  /** True when the platform already reports the checkout as completed. */
  completed: boolean
}

export type SkipReason =
  | 'no_phone'
  | 'invalid_phone'
  | 'no_consent'
  | 'below_minimum'
  | 'no_recovery_url'

/**
 * Digits-only phone Meta accepts, or null.
 *
 * Shopify stores phones in E.164 ("+447700900123") almost always, but
 * storefronts with a free-text phone field also produce national
 * numbers ("07700 900123"). Those are only usable when the merchant
 * has set a default country code; we never guess one, because a wrong
 * guess delivers a cart reminder to a stranger in another country.
 */
export function normalizeRecoveryPhone(
  raw: string | null | undefined,
  defaultCountryCode: string | null,
): string | null {
  if (!raw) return null
  const compact = raw.trim().replace(/[\s().-]/g, '')
  if (!compact) return null
  let digits: string
  if (compact.startsWith('+')) {
    digits = compact.slice(1)
  } else if (compact.startsWith('00')) {
    digits = compact.slice(2)
  } else {
    if (!defaultCountryCode) return null
    digits = defaultCountryCode + compact.replace(/^0+/, '')
  }
  if (!/^\d+$/.test(digits)) return null
  return isValidE164(digits) ? digits : null
}

/** Why this checkout must never be messaged, or null if it may be. */
export function skipReasonFor(
  checkout: Pick<
    NormalizedCheckout,
    'phone_raw' | 'marketing_consent' | 'total_price' | 'recovery_url'
  >,
  settings: Pick<
    RecoverySettings,
    'require_marketing_consent' | 'min_cart_value' | 'default_country_code'
  >,
): SkipReason | null {
  if (!checkout.phone_raw || !checkout.phone_raw.trim()) return 'no_phone'
  if (!normalizeRecoveryPhone(checkout.phone_raw, settings.default_country_code)) {
    return 'invalid_phone'
  }
  if (settings.require_marketing_consent && !checkout.marketing_consent) return 'no_consent'
  if (checkout.total_price < settings.min_cart_value) return 'below_minimum'
  if (!checkout.recovery_url) return 'no_recovery_url'
  return null
}

/** Default wait before the first message when no sequence exists yet. */
export const FALLBACK_FIRST_DELAY_MINUTES = 60

/**
 * When step `index` is due, or null when the sequence is finished.
 * Delays are cumulative from abandonment. A step whose time already
 * passed (cron outage, late webhook) is due immediately rather than
 * skipped — but see `isStale`.
 */
export function stepDueAt(
  abandonedAt: Date,
  steps: { delay_minutes: number }[],
  index: number,
): Date | null {
  if (index < 0) return null
  if (steps.length === 0) {
    return index === 0
      ? new Date(abandonedAt.getTime() + FALLBACK_FIRST_DELAY_MINUTES * 60_000)
      : null
  }
  const step = steps[index]
  if (!step) return null
  return new Date(abandonedAt.getTime() + step.delay_minutes * 60_000)
}

/**
 * A step this late is not sent: "you left something in your cart"
 * three weeks later reads as spam and hurts the number's quality
 * rating, which is what gets WhatsApp numbers restricted.
 */
export const MAX_LATENESS_MS = 24 * 60 * 60 * 1000

export function isStale(dueAt: Date, now: Date): boolean {
  return now.getTime() - dueAt.getTime() > MAX_LATENESS_MS
}
