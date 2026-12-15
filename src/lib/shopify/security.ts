// ============================================================
// Shopify request authentication. Pure (node:crypto only).
//
//   verifyWebhookHmac   X-Shopify-Hmac-Sha256: base64 HMAC-SHA256 of
//                       the RAW body with the app's client secret
//   verifyOAuthQuery    the `hmac` query param Shopify adds to the
//                       install / callback redirects: hex HMAC of the
//                       remaining params, sorted, joined as a query
//   isValidShopDomain   *.myshopify.com only — the domain is spliced
//                       into outbound URLs that carry our secret, so
//                       anything else is an SSRF / secret-leak vector
//   signState / verifyState
//                       OAuth `state`: binds the callback to the CRM
//                       account that started the install, expires
// ============================================================

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a)
  const bb = Buffer.from(b)
  return ab.length === bb.length && timingSafeEqual(ab, bb)
}

export function verifyWebhookHmac(
  rawBody: string | Buffer,
  header: string | null | undefined,
  secret: string,
): boolean {
  if (!header || !secret) return false
  const digest = createHmac('sha256', secret).update(rawBody).digest('base64')
  return safeEqual(digest, header.trim())
}

export function verifyOAuthQuery(params: URLSearchParams, secret: string): boolean {
  const supplied = params.get('hmac')
  if (!supplied || !secret) return false
  const message = [...params.entries()]
    .filter(([k]) => k !== 'hmac' && k !== 'signature')
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&')
  const digest = createHmac('sha256', secret).update(message).digest('hex')
  return safeEqual(digest, supplied.toLowerCase())
}

const SHOP_RE = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/

/**
 * Accepts "my-store", "my-store.myshopify.com", or a pasted admin URL
 * ("https://my-store.myshopify.com/admin"), returning the canonical
 * domain or null. Custom storefront domains are refused on purpose:
 * OAuth must run against the permanent myshopify.com host.
 */
export function normalizeShopDomain(input: string | null | undefined): string | null {
  if (!input) return null
  let s = input.trim().toLowerCase()
  s = s.replace(/^https?:\/\//, '').replace(/\/.*$/, '')
  if (/^[a-z0-9][a-z0-9-]*$/.test(s)) s = `${s}.myshopify.com`
  return SHOP_RE.test(s) && s.length <= 255 ? s : null
}

export function isValidShopDomain(shop: string | null | undefined): shop is string {
  return !!shop && SHOP_RE.test(shop)
}

interface StatePayload {
  a: string // account id
  u: string // user id
  s: string // shop domain
  n: string // nonce
  e: number // expiry, epoch ms
}

export const STATE_TTL_MS = 10 * 60 * 1000

/** Cookie tying the OAuth callback to the browser that started it. */
export const NONCE_COOKIE = 'shopify_oauth_nonce'

export function signState(
  input: { accountId: string; userId: string; shop: string },
  secret: string,
  now: number = Date.now(),
): { state: string; nonce: string } {
  const nonce = randomBytes(16).toString('hex')
  const payload: StatePayload = {
    a: input.accountId,
    u: input.userId,
    s: input.shop,
    n: nonce,
    e: now + STATE_TTL_MS,
  }
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const sig = createHmac('sha256', secret).update(body).digest('base64url')
  return { state: `${body}.${sig}`, nonce }
}

export function verifyState(
  state: string | null | undefined,
  secret: string,
  now: number = Date.now(),
): { accountId: string; userId: string; shop: string; nonce: string } | null {
  if (!state || !secret) return null
  const [body, sig, extra] = state.split('.')
  if (!body || !sig || extra !== undefined) return null
  const expected = createHmac('sha256', secret).update(body).digest('base64url')
  if (!safeEqual(expected, sig)) return null
  let payload: StatePayload
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (
    typeof payload?.a !== 'string' ||
    typeof payload.u !== 'string' ||
    typeof payload.s !== 'string' ||
    typeof payload.n !== 'string' ||
    typeof payload.e !== 'number'
  ) {
    return null
  }
  if (payload.e < now) return null
  return { accountId: payload.a, userId: payload.u, shop: payload.s, nonce: payload.n }
}
