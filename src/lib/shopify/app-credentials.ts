// ============================================================
// Which Shopify app a shop is connected through.
//
// Agency setup: every client store gets its own custom-distribution
// app (created in the operator's Dev Dashboard). Custom apps need no
// Shopify review and get level 2 customer data (phone numbers)
// immediately, but each one has its own client id + secret, so the
// install, OAuth callback and webhook HMAC must all use the secret of
// the app registered for *that* shop.
//
// Lookup order: a shopify_app_credentials row for the shop, else the
// deployment-wide app from env (SHOPIFY_API_KEY / SHOPIFY_API_SECRET).
// A shop with a row never falls back to the env secret.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import { decrypt } from '@/lib/whatsapp/encryption'
import { shopifyBaseConfig, shopifyConfig, type ShopifyAppConfig } from './admin-api'
import { isValidShopDomain } from './shop-domain'

export interface ResolvedShopifyApp {
  cfg: ShopifyAppConfig
  /** The client account this shop is reserved for; null for the shared env app. */
  accountId: string | null
  source: 'client_app' | 'env'
}

export async function resolveShopifyApp(
  db: SupabaseClient,
  shop: string | null | undefined,
): Promise<ResolvedShopifyApp | null> {
  const base = shopifyBaseConfig()
  if (!base) return null

  if (shop && isValidShopDomain(shop)) {
    const { data, error } = await db
      .from('shopify_app_credentials')
      .select('account_id, client_id, client_secret')
      .eq('shop_domain', shop)
      .maybeSingle()
    // Fail closed: if we can't tell whether the shop has its own app,
    // don't guess with the shared secret.
    if (error) throw new Error(`shopify app lookup failed: ${error.message}`)
    if (data?.client_id && data?.client_secret) {
      return {
        cfg: {
          ...base,
          apiKey: data.client_id as string,
          apiSecret: decrypt(data.client_secret as string),
        },
        accountId: data.account_id as string,
        source: 'client_app',
      }
    }
  }

  const env = shopifyConfig()
  return env ? { cfg: env, accountId: null, source: 'env' } : null
}

/** True when some way to connect a store exists on this deployment. */
export async function shopifyAvailableFor(
  db: SupabaseClient,
  accountId: string,
): Promise<boolean> {
  if (!shopifyBaseConfig()) return false
  if (shopifyConfig()) return true
  const { count } = await db
    .from('shopify_app_credentials')
    .select('shop_domain', { count: 'exact', head: true })
    .eq('account_id', accountId)
  return (count ?? 0) > 0
}
