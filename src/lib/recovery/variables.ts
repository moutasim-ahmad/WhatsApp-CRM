// ============================================================
// Template parameter rendering for recovery messages. Pure.
//
// A step's params are strings like "Hi {{first_name|there}}" — the
// part after "|" is the fallback when the value is empty. Meta rejects
// a template send with an empty parameter, so a missing value with no
// fallback renders as a single dash instead of failing the send.
// ============================================================

import type { CheckoutLineItem } from './checkout'

export interface RecoveryVariableSource {
  first_name: string | null
  customer_name: string | null
  total_price: number
  currency: string | null
  line_items: CheckoutLineItem[]
  recovery_url: string | null
  store_name: string | null
}

export const RECOVERY_VARIABLES = [
  'first_name',
  'customer_name',
  'checkout_url',
  'checkout_path',
  'total',
  'currency',
  'items',
  'first_item',
  'item_count',
  'store_name',
] as const

export type RecoveryVariable = (typeof RECOVERY_VARIABLES)[number]

const EMPTY_FALLBACK = '-'

export function formatMoney(amount: number, currency: string | null): string {
  if (!Number.isFinite(amount)) return ''
  if (currency && /^[A-Z]{3}$/.test(currency)) {
    try {
      return new Intl.NumberFormat('en', { style: 'currency', currency }).format(amount)
    } catch {
      // Unknown ISO code — fall through to the plain form.
    }
  }
  return `${amount.toFixed(2)}${currency ? ` ${currency}` : ''}`
}

export function checkoutPath(url: string | null): string {
  if (!url) return ''
  try {
    const u = new URL(url)
    return `${u.pathname}${u.search}`.replace(/^\/+/, '')
  } catch {
    return ''
  }
}

export function variableValue(name: string, src: RecoveryVariableSource): string {
  switch (name) {
    case 'first_name':
      return (src.first_name || '').trim()
    case 'customer_name':
      return (src.customer_name || '').trim()
    case 'checkout_url':
      return src.recovery_url || ''
    case 'checkout_path':
      // For a template URL button defined as "https://your-store.com/{{1}}":
      // everything after the host, without the leading slash.
      return checkoutPath(src.recovery_url)
    case 'total':
      return formatMoney(src.total_price, src.currency)
    case 'currency':
      return src.currency || ''
    case 'items': {
      const names = src.line_items.map((li) =>
        li.quantity > 1 ? `${li.title} x${li.quantity}` : li.title,
      )
      if (names.length <= 3) return names.join(', ')
      return `${names.slice(0, 3).join(', ')} +${names.length - 3} more`
    }
    case 'first_item':
      return src.line_items[0]?.title ?? ''
    case 'item_count':
      return String(src.line_items.reduce((n, li) => n + (li.quantity || 0), 0))
    case 'store_name':
      return (src.store_name || '').trim()
    default:
      return ''
  }
}

/** Meta forbids newlines/tabs and 4+ consecutive spaces in parameters. */
function sanitizeForMeta(s: string): string {
  return s.replace(/[\r\n\t]+/g, ' ').replace(/ {4,}/g, '   ').trim()
}

export function renderParam(template: string, src: RecoveryVariableSource): string {
  const out = template.replace(
    /\{\{\s*([a-z_]+)\s*(?:\|([^}]*))?\}\}/g,
    (_m, name: string, fallback: string | undefined) => {
      const v = variableValue(name, src)
      return v || (fallback ?? '').trim()
    },
  )
  const clean = sanitizeForMeta(out)
  return clean || EMPTY_FALLBACK
}

export function renderParams(params: string[], src: RecoveryVariableSource): string[] {
  return params.map((p) => renderParam(p, src))
}
