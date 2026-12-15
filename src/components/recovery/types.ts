export interface RecoveryStats {
  total: number
  pending: number
  contacted: number
  recovered: number
  recovered_after_message: number
  exhausted: number
  skipped: number
  messaged: number
  abandoned_value: number
  recovered_value: number
}

export interface CheckoutListRow {
  id: string
  source: 'shopify' | 'api'
  customer_name: string | null
  email: string | null
  phone: string | null
  currency: string | null
  total_price: number | string
  status: 'pending' | 'contacted' | 'recovered' | 'exhausted' | 'skipped'
  skip_reason: string | null
  messages_sent: number
  next_run_at: string | null
  last_error: string | null
  recovered_amount: number | string | null
  created_at: string
}

export interface ShopifyStoreRow {
  id: string
  shop_domain: string
  shop_name: string | null
  status: 'active' | 'uninstalled'
  installed_at: string
}

export const SKIP_REASONS = [
  'no_phone',
  'invalid_phone',
  'no_consent',
  'below_minimum',
  'no_recovery_url',
  'recovery_disabled',
  'sequence_complete',
  'opted_out',
  'send_failed',
  'store_uninstalled',
  'store_disconnected',
] as const
