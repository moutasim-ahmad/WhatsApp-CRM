// ============================================================
// Shopify Admin API calls made by the install flow.
//
// Every URL is built from a shop domain that already passed
// isValidShopDomain, so the client secret and access tokens can only
// ever be sent to *.myshopify.com.
// ============================================================

import { isValidShopDomain } from './security'

export interface ShopifyAppConfig {
  apiKey: string
  apiSecret: string
  scopes: string
  apiVersion: string
  appUrl: string
}

export const DEFAULT_SCOPES = 'read_orders,read_customers,read_checkouts'
export const DEFAULT_API_VERSION = '2026-10'

/** Deployment-wide settings shared by every Shopify app we talk to. */
export interface ShopifyBaseConfig {
  scopes: string
  apiVersion: string
  appUrl: string
}

/** Null when NEXT_PUBLIC_SITE_URL is missing (callbacks need it). */
export function shopifyBaseConfig(): ShopifyBaseConfig | null {
  const appUrl = (process.env.NEXT_PUBLIC_SITE_URL || process.env.SITE_URL || '').trim()
  if (!appUrl) return null
  return {
    scopes: process.env.SHOPIFY_SCOPES?.trim() || DEFAULT_SCOPES,
    apiVersion: process.env.SHOPIFY_API_VERSION?.trim() || DEFAULT_API_VERSION,
    appUrl: appUrl.replace(/\/+$/, ''),
  }
}

/**
 * The deployment-wide app from env (a public or unlisted app shared by
 * every store). Null when not configured — per-client custom apps
 * (see app-credentials.ts) work without it.
 */
export function shopifyConfig(): ShopifyAppConfig | null {
  const base = shopifyBaseConfig()
  const apiKey = process.env.SHOPIFY_API_KEY?.trim()
  const apiSecret = process.env.SHOPIFY_API_SECRET?.trim()
  if (!base || !apiKey || !apiSecret) return null
  return { ...base, apiKey, apiSecret }
}

export function authorizeUrl(cfg: ShopifyAppConfig, shop: string, state: string): string {
  if (!isValidShopDomain(shop)) throw new Error('invalid shop domain')
  const u = new URL(`https://${shop}/admin/oauth/authorize`)
  u.searchParams.set('client_id', cfg.apiKey)
  u.searchParams.set('scope', cfg.scopes)
  u.searchParams.set('redirect_uri', `${cfg.appUrl}/api/shopify/callback`)
  u.searchParams.set('state', state)
  return u.toString()
}

async function shopifyFetch(url: string, init: RequestInit): Promise<Response> {
  return fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(15_000) })
}

export async function exchangeCodeForToken(
  cfg: ShopifyAppConfig,
  shop: string,
  code: string,
): Promise<{ access_token: string; scope: string }> {
  if (!isValidShopDomain(shop)) throw new Error('invalid shop domain')
  const res = await shopifyFetch(`https://${shop}/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ client_id: cfg.apiKey, client_secret: cfg.apiSecret, code }),
  })
  if (!res.ok) throw new Error(`token exchange failed (${res.status})`)
  const body = (await res.json()) as { access_token?: string; scope?: string }
  if (!body.access_token) throw new Error('token exchange returned no token')
  return { access_token: body.access_token, scope: body.scope ?? '' }
}

async function graphql<T>(
  cfg: ShopifyAppConfig,
  shop: string,
  token: string,
  query: string,
  variables?: Record<string, unknown>,
): Promise<T> {
  if (!isValidShopDomain(shop)) throw new Error('invalid shop domain')
  const res = await shopifyFetch(`https://${shop}/admin/api/${cfg.apiVersion}/graphql.json`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-shopify-access-token': token },
    body: JSON.stringify({ query, variables }),
  })
  if (!res.ok) throw new Error(`Shopify API error (${res.status})`)
  const body = (await res.json()) as { data?: T; errors?: unknown }
  if (body.errors || !body.data) {
    throw new Error(`Shopify API error: ${JSON.stringify(body.errors ?? 'no data').slice(0, 300)}`)
  }
  return body.data
}

export async function fetchShopInfo(
  cfg: ShopifyAppConfig,
  shop: string,
  token: string,
): Promise<{ name: string | null; currency: string | null }> {
  const data = await graphql<{ shop: { name: string; currencyCode: string } }>(
    cfg,
    shop,
    token,
    '{ shop { name currencyCode } }',
  )
  return { name: data.shop?.name ?? null, currency: data.shop?.currencyCode ?? null }
}

/**
 * Topics this app subscribes to at install. The mandatory privacy
 * topics (customers/data_request, customers/redact, shop/redact) are
 * NOT registerable via the API; they are set once in the app's
 * configuration (shopify.app.toml / Partner dashboard) and point at
 * the same endpoint.
 */
export const WEBHOOK_TOPICS = [
  'CHECKOUTS_CREATE',
  'CHECKOUTS_UPDATE',
  'ORDERS_CREATE',
  'APP_UNINSTALLED',
] as const

export async function registerWebhooks(
  cfg: ShopifyAppConfig,
  shop: string,
  token: string,
): Promise<string[]> {
  const mutation = `
    mutation Sub($topic: WebhookSubscriptionTopic!, $uri: String!) {
      webhookSubscriptionCreate(topic: $topic, webhookSubscription: { uri: $uri, format: JSON }) {
        userErrors { field message }
      }
    }`
  const failures: string[] = []
  for (const topic of WEBHOOK_TOPICS) {
    try {
      const data = await graphql<{
        webhookSubscriptionCreate: { userErrors: { message: string }[] }
      }>(cfg, shop, token, mutation, { topic, uri: `${cfg.appUrl}/api/shopify/webhooks` })
      const errs = data.webhookSubscriptionCreate?.userErrors ?? []
      // Re-installs hit "Address for this topic has already been taken".
      if (errs.length && !errs.every((e) => /already been taken/i.test(e.message))) {
        failures.push(`${topic}: ${errs.map((e) => e.message).join('; ')}`)
      }
    } catch (err) {
      failures.push(`${topic}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  return failures
}
