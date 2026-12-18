'use client'

import { Fragment, useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { Copy, Plus, Store } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import type { ClientSummary } from '@/lib/platform/clients'

type LoadState = 'loading' | 'ready' | 'forbidden' | 'error'

async function fetchJson(url: string, init?: RequestInit) {
  const res = await fetch(url, init)
  const body = await res.json().catch(() => ({}))
  return { ok: res.ok, status: res.status, body }
}

export default function PlatformPage() {
  const t = useTranslations('Platform')
  const [state, setState] = useState<LoadState>('loading')
  const [clients, setClients] = useState<ClientSummary[]>([])
  const [signupMode, setSignupMode] = useState<'open' | 'invite_only'>('open')
  const [showNew, setShowNew] = useState(false)
  const [form, setForm] = useState({ name: '', owner_email: '', owner_name: '' })
  const [creating, setCreating] = useState(false)
  const [link, setLink] = useState<{ client: string; url: string } | null>(null)
  const [appFor, setAppFor] = useState<string | null>(null)
  const [appForm, setAppForm] = useState({ shop_domain: '', client_id: '', client_secret: '' })

  async function load() {
    const [c, s] = await Promise.all([fetchJson('/api/platform/clients'), fetchJson('/api/platform/settings')])
    if (c.status === 401 || c.status === 403) return setState('forbidden')
    if (!c.ok) return setState('error')
    setClients(c.body.clients ?? [])
    if (s.ok) setSignupMode(s.body.signup_mode)
    setState('ready')
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load()
  }, [])

  const createClient = async () => {
    setCreating(true)
    const r = await fetchJson('/api/platform/clients', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(form),
    })
    setCreating(false)
    if (!r.ok) return toast.error(r.body.error ?? t('createFailed'))
    toast.success(t('created'))
    if (r.body.access_link) setLink({ client: form.name, url: r.body.access_link })
    setForm({ name: '', owner_email: '', owner_name: '' })
    setShowNew(false)
    void load()
  }

  const newLink = async (c: ClientSummary) => {
    const r = await fetchJson(`/api/platform/clients/${c.id}/access-link`, { method: 'POST' })
    if (!r.ok) return toast.error(r.body.error ?? t('linkFailed'))
    setLink({ client: c.name, url: r.body.access_link })
  }

  const saveApp = async (c: ClientSummary) => {
    const r = await fetchJson(`/api/platform/clients/${c.id}/shopify-app`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(appForm),
    })
    if (!r.ok) return toast.error(r.body.error ?? t('appFailed'))
    toast.success(t('appSaved'))
    setAppFor(null)
    setAppForm({ shop_domain: '', client_id: '', client_secret: '' })
    void load()
  }

  const removeApp = async (c: ClientSummary, shop: string) => {
    if (!window.confirm(t('appRemoveConfirm', { shop }))) return
    const r = await fetchJson(`/api/platform/clients/${c.id}/shopify-app?shop=${encodeURIComponent(shop)}`, {
      method: 'DELETE',
    })
    if (!r.ok) return toast.error(r.body.error ?? t('appFailed'))
    void load()
  }

  const toggleSignup = async (open: boolean) => {
    const mode = open ? 'open' : 'invite_only'
    const r = await fetchJson('/api/platform/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ signup_mode: mode }),
    })
    if (!r.ok) return toast.error(r.body.error ?? t('settingsFailed'))
    setSignupMode(mode)
  }

  if (state === 'loading') return <p className="p-6 text-sm text-muted-foreground">{t('loading')}</p>
  if (state === 'forbidden') return <p className="p-6 text-sm text-muted-foreground">{t('forbidden')}</p>
  if (state === 'error') return <p className="p-6 text-sm text-destructive">{t('loadFailed')}</p>

  const money = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 0 })
  const date = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString() : t('never'))

  return (
    <div className="flex flex-col gap-6 p-4 lg:p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-foreground">{t('title')}</h1>
          <p className="text-sm text-muted-foreground">{t('subtitle')}</p>
        </div>
        <div className="flex items-center gap-4">
          <label className="flex items-center gap-2 text-sm text-muted-foreground">
            <Switch checked={signupMode === 'open'} onCheckedChange={(v) => void toggleSignup(Boolean(v))} />
            {signupMode === 'open' ? t('signupOpen') : t('signupInviteOnly')}
          </label>
          <Button onClick={() => setShowNew((v) => !v)}>
            <Plus className="mr-1 h-4 w-4" />
            {t('newClient')}
          </Button>
        </div>
      </div>

      {link && (
        <Card className="border-primary/30">
          <CardHeader>
            <CardTitle className="text-base">{t('linkTitle', { client: link.client })}</CardTitle>
            <CardDescription>{t('linkDesc')}</CardDescription>
          </CardHeader>
          <CardContent className="flex gap-2">
            <Input readOnly value={link.url} className="font-mono text-xs" />
            <Button
              variant="outline"
              onClick={() => {
                void navigator.clipboard.writeText(link.url)
                toast.success(t('copied'))
              }}
            >
              <Copy className="h-4 w-4" />
            </Button>
            <Button variant="ghost" onClick={() => setLink(null)}>
              {t('dismiss')}
            </Button>
          </CardContent>
        </Card>
      )}

      {showNew && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t('newClient')}</CardTitle>
            <CardDescription>{t('newClientDesc')}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-3">
            <div className="flex flex-col gap-2">
              <Label htmlFor="c-name">{t('clientName')}</Label>
              <Input id="c-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="c-email">{t('ownerEmail')}</Label>
              <Input
                id="c-email"
                type="email"
                value={form.owner_email}
                onChange={(e) => setForm({ ...form, owner_email: e.target.value })}
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="c-owner">{t('ownerName')}</Label>
              <Input
                id="c-owner"
                value={form.owner_name}
                onChange={(e) => setForm({ ...form, owner_name: e.target.value })}
              />
            </div>
            <div className="sm:col-span-3">
              <Button disabled={creating || !form.name || !form.owner_email} onClick={() => void createClient()}>
                {creating ? t('creating') : t('create')}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('colClient')}</TableHead>
                <TableHead>{t('colOwner')}</TableHead>
                <TableHead>{t('colWhatsapp')}</TableHead>
                <TableHead>{t('colShopify')}</TableHead>
                <TableHead>{t('colRecovery')}</TableHead>
                <TableHead className="text-right">{t('colRecovered')}</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {clients.length === 0 && (
                <TableRow>
                  <TableCell colSpan={7} className="py-8 text-center text-muted-foreground">
                    {t('empty')}
                  </TableCell>
                </TableRow>
              )}
              {clients.map((c) => (
                <Fragment key={c.id}>
                  <TableRow>
                    <TableCell>
                      <div className="font-medium text-foreground">{c.name}</div>
                      <div className="text-xs text-muted-foreground">
                        {t('members', { count: c.members })} · {date(c.created_at)}
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="text-sm">{c.owner_email ?? '—'}</div>
                      <div className="text-xs text-muted-foreground">
                        {t('lastSignIn', { date: date(c.owner_last_sign_in) })}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant={c.whatsapp_connected ? 'default' : 'outline'}>
                        {c.whatsapp_connected ? t('connected') : t('notConnected')}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      {c.shopify_store ? (
                        <div className="text-sm">
                          {c.shopify_store.shop_domain}
                          {c.shopify_store.status !== 'active' && (
                            <span className="text-xs text-muted-foreground"> ({t('uninstalled')})</span>
                          )}
                        </div>
                      ) : (
                        <span className="text-sm text-muted-foreground">—</span>
                      )}
                      {c.shopify_app_shops.map((s) => (
                        <div key={s} className="flex items-center gap-1 text-xs text-muted-foreground">
                          <Store className="h-3 w-3" />
                          {t('ownApp', { shop: s })}
                          <button
                            type="button"
                            className="underline hover:text-foreground"
                            onClick={() => void removeApp(c, s)}
                          >
                            {t('remove')}
                          </button>
                        </div>
                      ))}
                    </TableCell>
                    <TableCell>
                      <Badge variant={c.recovery_enabled ? 'default' : 'outline'}>
                        {c.recovery_enabled ? t('on') : t('off')}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right text-sm">
                      {c.stats_30d ? (
                        <>
                          <div>{money(c.stats_30d.recovered_value)}</div>
                          <div className="text-xs text-muted-foreground">
                            {t('recoveredOf', {
                              recovered: c.stats_30d.recovered_after_message,
                              messaged: c.stats_30d.messaged,
                            })}
                          </div>
                        </>
                      ) : (
                        '—'
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex flex-col items-end gap-1">
                        <Button size="sm" variant="outline" onClick={() => void newLink(c)}>
                          {t('accessLink')}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setAppFor(appFor === c.id ? null : c.id)}
                        >
                          {t('addApp')}
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                  {appFor === c.id && (
                    <TableRow>
                      <TableCell colSpan={7} className="whitespace-normal bg-muted/30">
                        <p className="mb-3 max-w-3xl text-xs text-muted-foreground">{t('appHelp')}</p>
                        <div className="grid gap-3 sm:grid-cols-4">
                          <Input
                            placeholder="store.myshopify.com"
                            value={appForm.shop_domain}
                            onChange={(e) => setAppForm({ ...appForm, shop_domain: e.target.value })}
                          />
                          <Input
                            placeholder={t('clientId')}
                            value={appForm.client_id}
                            onChange={(e) => setAppForm({ ...appForm, client_id: e.target.value })}
                          />
                          <Input
                            type="password"
                            placeholder={t('clientSecret')}
                            value={appForm.client_secret}
                            onChange={(e) => setAppForm({ ...appForm, client_secret: e.target.value })}
                          />
                          <Button onClick={() => void saveApp(c)}>{t('saveApp')}</Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  )}
                </Fragment>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  )
}
