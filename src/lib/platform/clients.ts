// ============================================================
// Operator-side client management (service role).
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export interface NewClientInput {
  name: string
  ownerEmail: string
  ownerName: string
}

export function parseNewClient(body: unknown): { ok: true; value: NewClientInput } | { ok: false; error: string } {
  if (!body || typeof body !== 'object') return { ok: false, error: 'Invalid body' }
  const b = body as Record<string, unknown>
  const name = typeof b.name === 'string' ? b.name.trim() : ''
  const ownerEmail = typeof b.owner_email === 'string' ? b.owner_email.trim().toLowerCase() : ''
  const ownerName = typeof b.owner_name === 'string' ? b.owner_name.trim() : ''
  if (!name || name.length > 120) return { ok: false, error: 'Client name is required (max 120 characters)' }
  if (!EMAIL_RE.test(ownerEmail) || ownerEmail.length > 254) return { ok: false, error: 'A valid owner email is required' }
  if (ownerName.length > 120) return { ok: false, error: 'Owner name is too long' }
  return { ok: true, value: { name, ownerEmail, ownerName: ownerName || ownerEmail.split('@')[0] } }
}

/**
 * A one-time link that signs the owner in and lands on "set your
 * password". Built from the hashed token rather than Supabase's
 * action_link so it goes through our /auth/callback (verifyOtp) and
 * works with the PKCE-only browser client. Expires with Supabase's
 * email OTP lifetime (1 hour by default).
 */
export async function createAccessLink(
  db: SupabaseClient,
  email: string,
  appUrl: string,
): Promise<string> {
  const { data, error } = await db.auth.admin.generateLink({ type: 'recovery', email })
  const hashed = data?.properties?.hashed_token
  if (error || !hashed) throw new Error(error?.message ?? 'no token returned')
  const u = new URL('/auth/callback', appUrl)
  u.searchParams.set('token_hash', hashed)
  u.searchParams.set('type', 'recovery')
  u.searchParams.set('next', '/reset-password')
  return u.toString()
}

export interface ClientSummary {
  id: string
  name: string
  created_at: string
  owner_email: string | null
  owner_name: string | null
  owner_last_sign_in: string | null
  members: number
  whatsapp_connected: boolean
  shopify_store: { shop_domain: string; status: string } | null
  shopify_app_shops: string[]
  recovery_enabled: boolean
  stats_30d: { total: number; messaged: number; recovered_after_message: number; recovered_value: number } | null
}

export async function listClients(db: SupabaseClient): Promise<ClientSummary[]> {
  const [accounts, profiles, wa, stores, apps, settings] = await Promise.all([
    db.from('accounts').select('id, name, owner_user_id, created_at').order('created_at', { ascending: false }),
    db.from('profiles').select('user_id, account_id, email, full_name'),
    db.from('whatsapp_config').select('account_id, status'),
    db.from('shopify_stores').select('account_id, shop_domain, status'),
    db.from('shopify_app_credentials').select('account_id, shop_domain'),
    db.from('checkout_recovery_settings').select('account_id, enabled'),
  ])
  for (const r of [accounts, profiles, wa, stores, apps, settings]) {
    if (r.error) throw new Error(r.error.message)
  }

  // Last sign-in tells the operator whether a client ever activated.
  const lastSignIn = new Map<string, string | null>()
  for (let page = 1; page <= 20; page++) {
    const { data, error } = await db.auth.admin.listUsers({ page, perPage: 1000 })
    if (error) break
    for (const u of data.users) lastSignIn.set(u.id, u.last_sign_in_at ?? null)
    if (data.users.length < 1000) break
  }

  const rows = accounts.data ?? []
  const stats = await Promise.all(
    rows.map(async (a) => {
      const { data } = await db.rpc('checkout_recovery_stats', { p_account_id: a.id })
      return (data ?? null) as Record<string, number> | null
    }),
  )

  return rows.map((a, i) => {
    const members = (profiles.data ?? []).filter((p) => p.account_id === a.id)
    const owner = members.find((p) => p.user_id === a.owner_user_id)
    const store = (stores.data ?? []).find((s) => s.account_id === a.id && s.status === 'active')
      ?? (stores.data ?? []).find((s) => s.account_id === a.id)
    const s = stats[i]
    return {
      id: a.id as string,
      name: a.name as string,
      created_at: a.created_at as string,
      owner_email: (owner?.email as string) ?? null,
      owner_name: (owner?.full_name as string) ?? null,
      owner_last_sign_in: lastSignIn.get(a.owner_user_id as string) ?? null,
      members: members.length,
      whatsapp_connected: (wa.data ?? []).some((w) => w.account_id === a.id && w.status === 'connected'),
      shopify_store: store ? { shop_domain: store.shop_domain as string, status: store.status as string } : null,
      shopify_app_shops: (apps.data ?? []).filter((x) => x.account_id === a.id).map((x) => x.shop_domain as string),
      recovery_enabled: (settings.data ?? []).some((x) => x.account_id === a.id && x.enabled),
      stats_30d: s
        ? {
            total: Number(s.total ?? 0),
            messaged: Number(s.messaged ?? 0),
            recovered_after_message: Number(s.recovered_after_message ?? 0),
            recovered_value: Number(s.recovered_value ?? 0),
          }
        : null,
    }
  })
}
