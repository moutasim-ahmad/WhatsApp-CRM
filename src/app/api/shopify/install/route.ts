import { NextResponse } from 'next/server'
import { requireRole, UnauthorizedError, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { authorizeUrl, shopifyBaseConfig } from '@/lib/shopify/admin-api'
import { resolveShopifyApp } from '@/lib/shopify/app-credentials'
import { NONCE_COOKIE, normalizeShopDomain, signState, STATE_TTL_MS } from '@/lib/shopify/security'

/**
 * Start connecting a Shopify store to the caller's CRM account.
 *
 *   GET /api/shopify/install?shop=my-store(.myshopify.com)
 *
 * Admin+ only: connecting a store makes the CRM message that store's
 * customers. The signed `state` carries the account id, and a nonce
 * cookie ties the callback to this browser.
 */
export async function GET(request: Request) {
  const url = new URL(request.url)
  const base = shopifyBaseConfig()
  if (!base) {
    return NextResponse.json(
      { error: 'Shopify is not configured on this server (NEXT_PUBLIC_SITE_URL).' },
      { status: 503 },
    )
  }

  const shop = normalizeShopDomain(url.searchParams.get('shop'))
  if (!shop) {
    return NextResponse.json({ error: 'Enter your store as my-store.myshopify.com' }, { status: 400 })
  }

  let ctx
  try {
    ctx = await requireRole('admin')
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      // A merchant who installed the app from Shopify lands here with no
      // CRM session: sign in (or sign up), then come straight back here
      // to finish connecting. Only the shop is carried over.
      const login = new URL('/login', base.appUrl)
      login.searchParams.set('next', `/api/shopify/install?shop=${shop}`)
      return NextResponse.redirect(login)
    }
    return toErrorResponse(err)
  }

  const back = (code: string) =>
    NextResponse.redirect(new URL(`/recovery?tab=connections&shopify=${code}`, base.appUrl))

  let app
  try {
    app = await resolveShopifyApp(supabaseAdmin(), shop)
  } catch (err) {
    console.error('[shopify install] app lookup failed:', err)
    return back('save_failed')
  }
  if (!app) return back('not_configured')
  // A per-client app is reserved for the client the operator picked.
  if (app.accountId && app.accountId !== ctx.accountId) return back('shop_taken')
  const cfg = app.cfg

  const { state, nonce } = signState(
    { accountId: ctx.accountId, userId: ctx.userId, shop },
    cfg.apiSecret,
  )
  const res = NextResponse.redirect(authorizeUrl(cfg, shop, state))
  res.cookies.set(NONCE_COOKIE, nonce, {
    httpOnly: true,
    secure: cfg.appUrl.startsWith('https://'),
    sameSite: 'lax',
    path: '/api/shopify',
    maxAge: Math.floor(STATE_TTL_MS / 1000),
  })
  return res
}
