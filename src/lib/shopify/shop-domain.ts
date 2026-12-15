// Shop-domain parsing, safe to import from client components (no
// node:crypto). See security.ts for why only *.myshopify.com is allowed.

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
