import { timingSafeEqual } from 'node:crypto'
import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { encrypt } from '@/lib/whatsapp/encryption'
import {
  exchangeCodeForToken,
  fetchShopInfo,
  registerWebhooks,
  shopifyBaseConfig,
} from '@/lib/shopify/admin-api'
import { resolveShopifyApp } from '@/lib/shopify/app-credentials'
import {
  NONCE_COOKIE,
  isValidShopDomain,
  verifyOAuthQuery,
  verifyState,
} from '@/lib/shopify/security'

/**
 * OAuth redirect target. Every check must pass before the code is
 * exchanged:
 *   - Shopify's query HMAC (the request really came from Shopify)
 *   - our signed, unexpired state (it started from a CRM admin)
 *   - the nonce cookie (…in this same browser — blocks login CSRF)
 *   - shop in the state === shop in the query
 * The account comes from the state, never from the query.
 */
export async function GET(request: Request) {
  const base = shopifyBaseConfig()
  if (!base) return NextResponse.json({ error: 'Shopify is not configured' }, { status: 503 })

  const url = new URL(request.url)
  const back = (code: string) => {
    const res = NextResponse.redirect(new URL(`/recovery?shopify=${code}`, base.appUrl))
    res.cookies.delete({ name: NONCE_COOKIE, path: '/api/shopify' })
    return res
  }

  const params = url.searchParams
  const shop = params.get('shop')
  const code = params.get('code')
  if (!isValidShopDomain(shop) || !code) return back('invalid_request')

  const db = supabaseAdmin()

  // The shop picks which app's secret to check against; a forged shop
  // gains nothing because the HMAC still has to match that secret.
  let app
  try {
    app = await resolveShopifyApp(db, shop)
  } catch (err) {
    console.error('[shopify callback] app lookup failed:', err)
    return back('save_failed')
  }
  if (!app) return back('not_configured')
  const cfg = app.cfg
  if (!verifyOAuthQuery(params, cfg.apiSecret)) return back('invalid_signature')

  const state = verifyState(params.get('state'), cfg.apiSecret)
  if (!state || state.shop !== shop) return back('invalid_state')
  if (app.accountId && app.accountId !== state.accountId) return back('shop_taken')

  const jar = await cookies()
  const cookieNonce = jar.get(NONCE_COOKIE)?.value ?? ''
  const a = Buffer.from(cookieNonce)
  const b = Buffer.from(state.nonce)
  if (a.length !== b.length || !timingSafeEqual(a, b)) return back('invalid_state')

  let token: { access_token: string; scope: string }
  try {
    token = await exchangeCodeForToken(cfg, shop, code)
  } catch (err) {
    console.error('[shopify callback] token exchange failed:', err)
    return back('token_failed')
  }

  const { data: existing } = await db
    .from('shopify_stores')
    .select('id, account_id, status')
    .eq('shop_domain', shop)
    .maybeSingle()
  if (existing && existing.account_id !== state.accountId && existing.status === 'active') {
    // One shop, one tenant. Moving it needs an uninstall first, so a
    // second account can't silently take over another's customers.
    return back('shop_taken')
  }

  let info: { name: string | null; currency: string | null } = { name: null, currency: null }
  try {
    info = await fetchShopInfo(cfg, shop, token.access_token)
  } catch (err) {
    console.warn('[shopify callback] shop info failed:', err)
  }

  const row = {
    account_id: state.accountId,
    shop_domain: shop,
    shop_name: info.name,
    currency: info.currency,
    access_token: encrypt(token.access_token),
    scopes: token.scope,
    status: 'active',
    installed_by: state.userId,
    installed_at: new Date().toISOString(),
    uninstalled_at: null,
  }
  const { error } = existing
    ? await db.from('shopify_stores').update(row).eq('id', existing.id)
    : await db.from('shopify_stores').insert(row)
  if (error) {
    console.error('[shopify callback] store save failed:', error)
    return back('save_failed')
  }

  const failures = await registerWebhooks(cfg, shop, token.access_token)
  if (failures.length) {
    console.error('[shopify callback] webhook registration failed:', failures)
    return back('webhooks_failed')
  }

  return back('connected')
}
