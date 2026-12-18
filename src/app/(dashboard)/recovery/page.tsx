'use client'

import { Suspense, useEffect, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { Loader2, ShoppingCart } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { useCan } from '@/hooks/use-can'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { DEFAULT_SETTINGS, type RecoverySettings } from '@/lib/recovery/settings'
import type { MessageTemplate } from '@/types'
import { RecoveryOverview } from '@/components/recovery/overview'
import { CheckoutsTable, type StatusFilter } from '@/components/recovery/checkouts-table'
import { SequenceEditor } from '@/components/recovery/sequence-editor'
import { Connections } from '@/components/recovery/connections'
import type {
  CheckoutListRow,
  RecoveryStats,
  ShopifyStoreRow,
} from '@/components/recovery/types'

const CALLBACK_CODES = [
  'connected',
  'shop_taken',
  'invalid_state',
  'invalid_signature',
  'invalid_request',
  'token_failed',
  'save_failed',
  'webhooks_failed',
  'not_configured',
] as const

const CHECKOUT_COLUMNS =
  'id, source, customer_name, email, phone, currency, total_price, status, skip_reason, messages_sent, next_run_at, last_error, recovered_amount, created_at'

// useSearchParams needs a Suspense boundary or the production build
// bails out of prerendering (same pattern as the settings page).
export default function RecoveryPage() {
  return (
    <Suspense fallback={null}>
      <RecoveryPageInner />
    </Suspense>
  )
}

function RecoveryPageInner() {
  const t = useTranslations('Recovery')
  const router = useRouter()
  const searchParams = useSearchParams()
  const canEdit = useCan('edit-settings')

  const [loading, setLoading] = useState(true)
  const [stats, setStats] = useState<RecoveryStats | null>(null)
  const [rows, setRows] = useState<CheckoutListRow[]>([])
  const [filter, setFilter] = useState<StatusFilter>('all')
  const [settings, setSettings] = useState<RecoverySettings>(DEFAULT_SETTINGS)
  const [shopifyConfigured, setShopifyConfigured] = useState(false)
  const [stores, setStores] = useState<ShopifyStoreRow[]>([])
  const [templates, setTemplates] = useState<MessageTemplate[]>([])
  const [currency, setCurrency] = useState<string | null>(null)
  const [tab, setTab] = useState<string>(searchParams.get('shopify') ? 'connections' : 'overview')

  async function loadCheckouts(f: StatusFilter) {
    const supabase = createClient()
    let q = supabase
      .from('abandoned_checkouts')
      .select(CHECKOUT_COLUMNS)
      .order('created_at', { ascending: false })
      .limit(200)
    if (f !== 'all') q = q.eq('status', f)
    const { data } = await q
    setRows((data ?? []) as CheckoutListRow[])
  }

  async function loadAll() {
    const supabase = createClient()
    const [settingsRes, statsRes, storesRes, templatesRes] = await Promise.all([
      fetch('/api/recovery/settings').then((r) => r.json()).catch(() => null),
      fetch('/api/recovery/stats').then((r) => r.json()).catch(() => null),
      supabase
        .from('shopify_stores')
        .select('id, shop_domain, shop_name, status, installed_at, currency')
        .order('installed_at', { ascending: false }),
      supabase.from('message_templates').select('*').order('name'),
    ])
    if (settingsRes?.settings) setSettings(settingsRes.settings)
    setShopifyConfigured(Boolean(settingsRes?.shopify_configured))
    setStats((statsRes?.stats as RecoveryStats | undefined) ?? null)
    const storeRows = (storesRes.data ?? []) as (ShopifyStoreRow & { currency: string | null })[]
    setStores(storeRows)
    setCurrency(storeRows.find((s) => s.status === 'active')?.currency ?? null)
    setTemplates((templatesRes.data ?? []) as MessageTemplate[])
  }

  useEffect(() => {
    // Initial fetch; every setState in these runs after an await.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    Promise.all([loadAll(), loadCheckouts('all')]).finally(() => setLoading(false))
    // Initial load only; later refreshes are explicit (filter, disconnect).
  }, [])

  // Report the result of a Shopify install, then drop the query param.
  useEffect(() => {
    const code = searchParams.get('shopify')
    if (!code) return
    if ((CALLBACK_CODES as readonly string[]).includes(code)) {
      const msg = t(`callback.${code as (typeof CALLBACK_CODES)[number]}`)
      if (code === 'connected') toast.success(msg)
      else toast.error(msg)
    }
    router.replace('/recovery')
  }, [searchParams, router, t])

  const changeFilter = (f: StatusFilter) => {
    setFilter(f)
    void loadCheckouts(f)
  }

  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    )
  }

  const noStore = !stores.some((s) => s.status === 'active')

  return (
    <div className="space-y-6">
      <div className="flex items-start gap-3">
        <ShoppingCart className="mt-1 h-5 w-5 text-primary" />
        <div>
          <h1 className="text-xl font-semibold text-foreground">{t('title')}</h1>
          <p className="text-sm text-muted-foreground">{t('subtitle')}</p>
        </div>
      </div>

      {(!settings.enabled || (noStore && rows.length === 0)) && (
        <div className="rounded-lg border border-border bg-muted/40 p-4 text-sm text-muted-foreground">
          <p className="font-medium text-foreground">{t('setup.title')}</p>
          <ol className="mt-2 list-decimal space-y-1 pl-5">
            <li>{t('setup.step1')}</li>
            <li>{t('setup.step2')}</li>
            <li>{t('setup.step3')}</li>
          </ol>
        </div>
      )}

      <Tabs value={tab} onValueChange={(v) => setTab(String(v))}>
        <TabsList>
          <TabsTrigger value="overview">{t('tabs.overview')}</TabsTrigger>
          <TabsTrigger value="checkouts">{t('tabs.checkouts')}</TabsTrigger>
          <TabsTrigger value="sequence">{t('tabs.sequence')}</TabsTrigger>
          <TabsTrigger value="connections">{t('tabs.connections')}</TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="pt-4">
          <RecoveryOverview stats={stats} currency={currency} />
        </TabsContent>
        <TabsContent value="checkouts" className="pt-4">
          <CheckoutsTable rows={rows} filter={filter} onFilterChange={changeFilter} />
        </TabsContent>
        <TabsContent value="sequence" className="pt-4">
          <SequenceEditor
            initial={settings}
            templates={templates}
            canEdit={canEdit}
            onSaved={setSettings}
          />
        </TabsContent>
        <TabsContent value="connections" className="pt-4">
          <Connections
            stores={stores}
            shopifyConfigured={shopifyConfigured}
            canEdit={canEdit}
            onChanged={() => void loadAll()}
          />
        </TabsContent>
      </Tabs>
    </div>
  )
}
