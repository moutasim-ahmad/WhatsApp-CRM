'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { Store } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { normalizeShopDomain } from '@/lib/shopify/shop-domain'
import type { ShopifyStoreRow } from './types'

export function Connections({
  stores,
  shopifyConfigured,
  canEdit,
  onChanged,
}: {
  stores: ShopifyStoreRow[]
  shopifyConfigured: boolean
  canEdit: boolean
  onChanged: () => void
}) {
  const t = useTranslations('Recovery.connections')
  const [shop, setShop] = useState('')
  const normalized = normalizeShopDomain(shop)

  const connect = () => {
    if (!normalized) return
    // A full navigation, not router.push: the install route answers with
    // a redirect to Shopify's OAuth screen on another origin.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.href = `/api/shopify/install?shop=${encodeURIComponent(normalized)}`
  }

  const disconnect = async (id: string) => {
    if (!window.confirm(t('disconnectConfirm'))) return
    const res = await fetch(`/api/shopify/stores/${id}`, { method: 'DELETE' })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      toast.error(body.error ?? t('disconnectFailed'))
      return
    }
    toast.success(t('disconnected'))
    onChanged()
  }

  const origin = typeof window === 'undefined' ? 'https://your-crm.example' : window.location.origin
  const curl = `curl -X POST ${origin}/api/v1/checkouts \\
  -H "Authorization: Bearer $WACRM_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"id":"cart_123","phone":"+447700900123","first_name":"Sam",
       "marketing_consent":true,"currency":"GBP","total":59.9,
       "items":[{"title":"Tee","quantity":2,"price":29.95}],
       "checkout_url":"https://shop.example/cart/recover/abc"}'

# when it converts:
curl -X POST ${origin}/api/v1/checkouts/cart_123/complete \\
  -H "Authorization: Bearer $WACRM_API_KEY" -d '{"order_id":"1042","total":59.9}'`

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>{t('shopifyTitle')}</CardTitle>
          <CardDescription>{t('shopifyDesc')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {stores.length > 0 && (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {stores.map((s) => (
                <li key={s.id} className="flex items-center justify-between gap-3 p-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <Store className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-foreground">
                        {s.shop_name || s.shop_domain}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">{s.shop_domain}</p>
                    </div>
                    <Badge variant="outline">
                      {s.status === 'active' ? t('active') : t('inactive')}
                    </Badge>
                  </div>
                  {s.status === 'active' && (
                    <Button variant="outline" size="sm" disabled={!canEdit} onClick={() => disconnect(s.id)}>
                      {t('disconnect')}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}

          {shopifyConfigured ? (
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                placeholder="your-store.myshopify.com"
                value={shop}
                onChange={(e) => setShop(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && connect()}
                disabled={!canEdit}
              />
              <Button onClick={connect} disabled={!canEdit || !normalized}>
                {t('connect')}
              </Button>
            </div>
          ) : (
            <p className="rounded-md border border-border bg-muted/40 p-3 text-sm text-muted-foreground">
              {t('notConfigured')}
            </p>
          )}
          {!canEdit && <p className="text-xs text-muted-foreground">{t('adminOnly')}</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('apiTitle')}</CardTitle>
          <CardDescription>{t('apiDesc')}</CardDescription>
        </CardHeader>
        <CardContent>
          <pre className="overflow-x-auto rounded-md bg-muted p-3 text-xs text-foreground">{curl}</pre>
        </CardContent>
      </Card>
    </div>
  )
}
