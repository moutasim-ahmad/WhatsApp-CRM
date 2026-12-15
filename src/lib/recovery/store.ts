// ============================================================
// Checkout persistence — the one place that writes abandoned_checkouts
// from an ingestion path (Shopify webhook or public API).
//
// Service-role client in, tenant id explicit on every query: these
// callers have no user session, so RLS is not what isolates tenants
// here — the `.eq('account_id', …)` on every statement is.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import { isUniqueViolation } from '@/lib/contacts/dedupe'
import {
  normalizeRecoveryPhone,
  skipReasonFor,
  stepDueAt,
  type NormalizedCheckout,
} from './checkout'
import { settingsFromRow, type RecoverySettings } from './settings'

export type CheckoutSource = 'shopify' | 'api'

export async function loadRecoverySettings(
  db: SupabaseClient,
  accountId: string,
): Promise<RecoverySettings> {
  const { data, error } = await db
    .from('checkout_recovery_settings')
    .select('*')
    .eq('account_id', accountId)
    .maybeSingle()
  if (error) throw new Error(`recovery settings lookup failed: ${error.message}`)
  return settingsFromRow(data as Record<string, unknown> | null)
}

export interface UpsertCheckoutInput {
  accountId: string
  source: CheckoutSource
  storeId?: string | null
  checkout: NormalizedCheckout
}

export type UpsertOutcome =
  | 'created'
  | 'updated'
  | 'rescheduled'
  | 'ignored_recovered'
  | 'completed'

const LIVE = ['pending', 'contacted'] as const

function descriptiveFields(c: NormalizedCheckout, settings: RecoverySettings) {
  const digits = normalizeRecoveryPhone(c.phone_raw, settings.default_country_code)
  return {
    customer_name: c.customer_name?.slice(0, 200) ?? null,
    first_name: c.first_name?.slice(0, 100) ?? null,
    email: c.email?.slice(0, 320) ?? null,
    // Stored in "+digits" form when we could parse it, so the runner and
    // the UI agree on what number will be messaged.
    phone: digits ? `+${digits}` : (c.phone_raw?.slice(0, 40) ?? null),
    marketing_consent: c.marketing_consent,
    currency: c.currency?.slice(0, 8) ?? null,
    total_price: c.total_price,
    line_items: c.line_items,
    recovery_url: c.recovery_url?.slice(0, 2000) ?? null,
  }
}

function schedule(c: NormalizedCheckout, settings: RecoverySettings) {
  const skip = skipReasonFor(c, settings)
  if (skip) {
    return { status: 'skipped', skip_reason: skip, next_run_at: null, next_step_index: 0 }
  }
  const due = stepDueAt(c.abandoned_at, settings.steps, 0)
  return {
    status: 'pending',
    skip_reason: null,
    next_run_at: due ? due.toISOString() : null,
    next_step_index: 0,
  }
}

export async function upsertCheckout(
  db: SupabaseClient,
  input: UpsertCheckoutInput,
  settingsOverride?: RecoverySettings,
): Promise<UpsertOutcome> {
  const { accountId, source, checkout } = input

  if (checkout.completed) {
    // Shopify sends a final checkouts/update with completed_at when the
    // order goes through. orders/create carries the amount; this just
    // stops any further follow-up immediately.
    await markRecovered(db, {
      accountId,
      source,
      externalId: checkout.external_id,
      orderId: null,
      amount: checkout.total_price,
    })
    return 'completed'
  }

  const settings = settingsOverride ?? (await loadRecoverySettings(db, accountId))

  const { data: existing, error: findErr } = await db
    .from('abandoned_checkouts')
    .select('id, status, messages_sent')
    .eq('account_id', accountId)
    .eq('source', source)
    .eq('external_id', checkout.external_id)
    .maybeSingle()
  if (findErr) throw new Error(`checkout lookup failed: ${findErr.message}`)

  const fields = descriptiveFields(checkout, settings)

  if (!existing) {
    const { error } = await db.from('abandoned_checkouts').insert({
      account_id: accountId,
      store_id: input.storeId ?? null,
      source,
      external_id: checkout.external_id,
      abandoned_at: checkout.abandoned_at.toISOString(),
      ...fields,
      ...schedule(checkout, settings),
    })
    if (!error) return 'created'
    // Shopify fires checkouts/create and checkouts/update within
    // milliseconds of each other; the loser of that race updates.
    if (!isUniqueViolation(error)) throw new Error(`checkout insert failed: ${error.message}`)
    return upsertCheckout(db, input, settings)
  }

  if (existing.status === 'recovered') return 'ignored_recovered'

  // Nothing sent yet: the shopper is still active, so push the first
  // follow-up back to count from this latest activity.
  if ((existing.messages_sent as number) === 0 && existing.status !== 'exhausted') {
    const { error } = await db
      .from('abandoned_checkouts')
      .update({
        ...fields,
        abandoned_at: checkout.abandoned_at.toISOString(),
        ...schedule(checkout, settings),
      })
      .eq('id', existing.id)
      .eq('account_id', accountId)
      .eq('messages_sent', 0)
    if (error) throw new Error(`checkout update failed: ${error.message}`)
    return 'rescheduled'
  }

  // Mid-sequence: refresh what we show and render, keep the schedule.
  const { error } = await db
    .from('abandoned_checkouts')
    .update(fields)
    .eq('id', existing.id)
    .eq('account_id', accountId)
  if (error) throw new Error(`checkout update failed: ${error.message}`)
  return 'updated'
}

export interface MarkRecoveredInput {
  accountId: string
  source: CheckoutSource
  externalId: string
  orderId: string | null
  amount: number | null
}

/** Returns true when a checkout row was moved to `recovered`. */
export async function markRecovered(
  db: SupabaseClient,
  input: MarkRecoveredInput,
): Promise<boolean> {
  const update: Record<string, unknown> = {
    status: 'recovered',
    recovered_at: new Date().toISOString(),
    next_run_at: null,
    lease_until: null,
  }
  if (input.orderId) update.recovered_order_id = input.orderId.slice(0, 100)
  if (input.amount != null) update.recovered_amount = input.amount

  const { data, error } = await db
    .from('abandoned_checkouts')
    .update(update)
    .eq('account_id', input.accountId)
    .eq('source', input.source)
    .eq('external_id', input.externalId)
    .in('status', [...LIVE, 'exhausted', 'skipped'])
    .select('id')
  if (error) throw new Error(`mark recovered failed: ${error.message}`)

  if (data && data.length > 0) return true

  // Already recovered via the checkout's completed_at update: attach the
  // order id / amount that only orders/create carries.
  if (input.orderId) {
    await db
      .from('abandoned_checkouts')
      .update({
        recovered_order_id: input.orderId.slice(0, 100),
        ...(input.amount != null ? { recovered_amount: input.amount } : {}),
      })
      .eq('account_id', input.accountId)
      .eq('source', input.source)
      .eq('external_id', input.externalId)
      .eq('status', 'recovered')
      .is('recovered_order_id', null)
  }
  return false
}
