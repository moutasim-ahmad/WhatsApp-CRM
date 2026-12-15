// ============================================================
// Recovery runner — one cron pass over due abandoned checkouts.
//
// Flow per checkout (rows arrive leased by claim_due_checkouts, so two
// overlapping passes never send the same step twice):
//
//   1. re-check against the account's CURRENT settings (merchant may
//      have switched recovery off or changed the sequence since)
//   2. skip opted-out contacts (contact tagged "opt-out")
//   3. find-or-create contact + conversation, send the step's template
//      through the account's own WhatsApp number (so Meta bills the
//      merchant's WABA, never ours)
//   4. record the attempt, advance to the next step or finish
//
// A failed send advances too: retrying a template Meta rejected (bad
// params, paused template, number not on WhatsApp) every few minutes
// burns the merchant's quality rating for nothing. The error is kept on
// the row and the attempt log for the UI.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import { engineSendTemplate } from '@/lib/automations/meta-send'
import { resolveAuditUserId } from '@/lib/api/v1/contacts'
import { findExistingContact } from '@/lib/contacts/dedupe'
import { resolveConversationByPhone } from '@/lib/whatsapp/resolve-conversation'
import {
  isStale,
  normalizeRecoveryPhone,
  skipReasonFor,
  stepDueAt,
  type CheckoutLineItem,
} from './checkout'
import { loadRecoverySettings } from './store'
import type { RecoverySettings } from './settings'
import { renderParam, renderParams } from './variables'

export const OPT_OUT_TAG = 'opt-out'

export interface CheckoutRow {
  id: string
  account_id: string
  store_id: string | null
  customer_name: string | null
  first_name: string | null
  phone: string | null
  marketing_consent: boolean
  currency: string | null
  total_price: number | string
  line_items: CheckoutLineItem[] | null
  recovery_url: string | null
  status: string
  next_step_index: number
  messages_sent: number
  abandoned_at: string
}

export interface RunSummary {
  claimed: number
  sent: number
  failed: number
  skipped: number
  rescheduled: number
}

type Outcome = 'sent' | 'failed' | 'skipped' | 'rescheduled'

/** Pure decision for a claimed row, before any network I/O. */
export type Decision =
  | { kind: 'finish'; status: 'skipped' | 'exhausted'; reason: string }
  | { kind: 'reschedule'; at: Date }
  | { kind: 'skip_step'; reason: string }
  | { kind: 'send'; stepIndex: number; digits: string }

export function decide(row: CheckoutRow, settings: RecoverySettings, now: Date): Decision {
  const finished = row.messages_sent > 0 ? 'exhausted' : 'skipped'
  if (!settings.enabled) {
    return { kind: 'finish', status: finished, reason: 'recovery_disabled' }
  }
  const idx = row.next_step_index
  const step = settings.steps[idx]
  if (!step) return { kind: 'finish', status: finished, reason: 'sequence_complete' }

  const due = stepDueAt(new Date(row.abandoned_at), settings.steps, idx)!
  if (due.getTime() > now.getTime()) return { kind: 'reschedule', at: due }
  if (isStale(due, now)) return { kind: 'skip_step', reason: 'too_late' }

  const skip = skipReasonFor(
    {
      phone_raw: row.phone,
      marketing_consent: row.marketing_consent,
      total_price: Number(row.total_price),
      recovery_url: row.recovery_url,
    },
    settings,
  )
  if (skip) return { kind: 'finish', status: finished, reason: skip }

  const digits = normalizeRecoveryPhone(row.phone, settings.default_country_code)!
  return { kind: 'send', stepIndex: idx, digits }
}

export async function processDueCheckouts(
  db: SupabaseClient,
  opts: { limit?: number; now?: () => Date } = {},
): Promise<RunSummary> {
  const now = opts.now ?? (() => new Date())
  const { data, error } = await db.rpc('claim_due_checkouts', { p_limit: opts.limit ?? 50 })
  if (error) throw new Error(`claim failed: ${error.message}`)
  const rows = (data ?? []) as CheckoutRow[]

  const summary: RunSummary = { claimed: rows.length, sent: 0, failed: 0, skipped: 0, rescheduled: 0 }
  const settingsCache = new Map<string, RecoverySettings>()
  const storeNameCache = new Map<string, string | null>()

  for (const row of rows) {
    let outcome: Outcome
    try {
      let settings = settingsCache.get(row.account_id)
      if (!settings) {
        settings = await loadRecoverySettings(db, row.account_id)
        settingsCache.set(row.account_id, settings)
      }
      outcome = await processOne(db, row, settings, now(), storeNameCache)
    } catch (err) {
      // Infrastructure error (DB down mid-pass): leave the row for the
      // lease to lapse and the next pass to retry.
      console.error('[recovery] checkout failed:', row.id, err)
      outcome = 'failed'
    }
    summary[outcome]++
  }
  return summary
}

async function processOne(
  db: SupabaseClient,
  row: CheckoutRow,
  settings: RecoverySettings,
  now: Date,
  storeNames: Map<string, string | null>,
): Promise<Outcome> {
  const d = decide(row, settings, now)

  if (d.kind === 'finish') {
    await settle(db, row, { status: d.status, skip_reason: d.reason, next_run_at: null })
    return 'skipped'
  }
  if (d.kind === 'reschedule') {
    await settle(db, row, { next_run_at: d.at.toISOString() })
    return 'rescheduled'
  }
  if (d.kind === 'skip_step') {
    await advance(db, row, settings, { last_error: 'Follow-up skipped: more than 24h late' })
    return 'skipped'
  }

  // Opt-out: honour it before creating anything for this number.
  const existing = await findExistingContact(db, row.account_id, d.digits)
  if (existing && (await hasOptOutTag(db, row.account_id, existing.id))) {
    await settle(db, row, {
      status: row.messages_sent > 0 ? 'exhausted' : 'skipped',
      skip_reason: 'opted_out',
      next_run_at: null,
      contact_id: existing.id,
    })
    return 'skipped'
  }

  const step = settings.steps[d.stepIndex]
  const storeName = await resolveStoreName(db, row, storeNames)
  const vars = {
    first_name: row.first_name,
    customer_name: row.customer_name,
    total_price: Number(row.total_price),
    currency: row.currency,
    line_items: row.line_items ?? [],
    recovery_url: row.recovery_url,
    store_name: storeName,
  }
  const params = renderParams(step.params, vars)

  const buttonParams = step.button_params
    ? Object.fromEntries(
        Object.entries(step.button_params).map(([k, v]) => [Number(k), renderParam(v, vars)]),
      )
    : undefined
  const headerText = step.header_text ? renderParam(step.header_text, vars) : undefined

  let contactId: string | null = existing?.id ?? null
  try {
    const conv = await resolveConversationByPhone(
      db,
      row.account_id,
      `+${d.digits}`,
      row.customer_name,
    )
    contactId = conv.contactId
    const userId = await resolveAuditUserId(db, row.account_id)
    const { whatsapp_message_id } = await engineSendTemplate({
      accountId: row.account_id,
      userId,
      conversationId: conv.conversationId,
      contactId: conv.contactId,
      templateName: step.template_name,
      language: step.language,
      params,
      headerText,
      buttonParams,
    })
    await db.from('checkout_recovery_attempts').insert({
      account_id: row.account_id,
      checkout_id: row.id,
      step_index: d.stepIndex,
      template_name: step.template_name,
      status: 'sent',
      whatsapp_message_id,
    })
    await advance(db, { ...row, messages_sent: row.messages_sent + 1 }, settings, {
      contact_id: contactId,
      last_error: null,
    })
    return 'sent'
  } catch (err) {
    const message = (err instanceof Error ? err.message : String(err)).slice(0, 500)
    await db.from('checkout_recovery_attempts').insert({
      account_id: row.account_id,
      checkout_id: row.id,
      step_index: d.stepIndex,
      template_name: step.template_name,
      status: 'failed',
      error: message,
    })
    await advance(db, row, settings, { contact_id: contactId, last_error: message })
    return 'failed'
  }
}

/** Move to the next step, or finish the sequence. Releases the lease. */
async function advance(
  db: SupabaseClient,
  row: CheckoutRow,
  settings: RecoverySettings,
  extra: Record<string, unknown>,
) {
  const nextIndex = row.next_step_index + 1
  const nextDue = settings.steps[nextIndex]
    ? stepDueAt(new Date(row.abandoned_at), settings.steps, nextIndex)
    : null
  const sent = row.messages_sent
  await settle(db, row, {
    ...extra,
    messages_sent: sent,
    next_step_index: nextIndex,
    next_run_at: nextDue ? nextDue.toISOString() : null,
    status: nextDue ? (sent > 0 ? 'contacted' : 'pending') : sent > 0 ? 'exhausted' : 'skipped',
    ...(nextDue || sent > 0 ? {} : { skip_reason: 'send_failed' }),
  })
}

/**
 * Final write for a row in this pass. Guarded on a live status so an
 * order that landed while we were sending (status → recovered) is never
 * overwritten back to contacted.
 */
async function settle(db: SupabaseClient, row: CheckoutRow, update: Record<string, unknown>) {
  const { error } = await db
    .from('abandoned_checkouts')
    .update({ ...update, lease_until: null })
    .eq('id', row.id)
    .eq('account_id', row.account_id)
    .in('status', ['pending', 'contacted'])
  if (error) throw new Error(`checkout settle failed: ${error.message}`)
}

async function hasOptOutTag(db: SupabaseClient, accountId: string, contactId: string) {
  const { data, error } = await db
    .from('contact_tags')
    .select('tags!inner(name, account_id)')
    .eq('contact_id', contactId)
    .eq('tags.account_id', accountId)
    .ilike('tags.name', OPT_OUT_TAG)
    .limit(1)
  if (error) {
    // Fail closed: if we cannot tell, do not message.
    throw new Error(`opt-out lookup failed: ${error.message}`)
  }
  return (data ?? []).length > 0
}

async function resolveStoreName(
  db: SupabaseClient,
  row: CheckoutRow,
  cache: Map<string, string | null>,
): Promise<string | null> {
  const key = row.store_id ?? `account:${row.account_id}`
  if (cache.has(key)) return cache.get(key) ?? null
  let name: string | null = null
  if (row.store_id) {
    const { data } = await db
      .from('shopify_stores')
      .select('shop_name')
      .eq('id', row.store_id)
      .eq('account_id', row.account_id)
      .maybeSingle()
    name = (data?.shop_name as string | null) ?? null
  }
  if (!name) {
    const { data } = await db.from('accounts').select('name').eq('id', row.account_id).maybeSingle()
    name = (data?.name as string | null) ?? null
  }
  cache.set(key, name)
  return name
}
