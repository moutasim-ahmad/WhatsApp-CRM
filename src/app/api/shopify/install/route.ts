import { NextResponse } from 'next/server'
import { requireRole, UnauthorizedError, toErrorResponse } from '@/lib/auth/account'
import { authorizeUrl, shopifyConfig } from '@/lib/shopify/admin-api'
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
  const cfg = shopifyConfig()
  if (!cfg) {
    return NextResponse.json(
      { error: 'Shopify is not configured on this server (SHOPIFY_API_KEY / SHOPIFY_API_SECRET / NEXT_PUBLIC_SITE_URL).' },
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
      // An install that starts from Shopify's side lands here without a
      // CRM session: sign in first, then connect from the Recovery page.
      return NextResponse.redirect(new URL('/login', cfg.appUrl))
    }
    return toErrorResponse(err)
  }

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
