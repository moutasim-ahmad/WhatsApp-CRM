'use client'

import { useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { Loader2, Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import type { MessageTemplate } from '@/types'
import {
  MAX_STEPS,
  type RecoverySettings,
  type RecoveryStep,
} from '@/lib/recovery/settings'
import { RECOVERY_VARIABLES } from '@/lib/recovery/variables'
import { defaultStepValues, templateSlots } from '@/lib/recovery/template-slots'

type Unit = 'minutes' | 'hours' | 'days'
const UNIT_MINUTES: Record<Unit, number> = { minutes: 1, hours: 60, days: 1440 }

function splitDelay(minutes: number): { amount: number; unit: Unit } {
  if (minutes % 1440 === 0) return { amount: minutes / 1440, unit: 'days' }
  if (minutes % 60 === 0) return { amount: minutes / 60, unit: 'hours' }
  return { amount: minutes, unit: 'minutes' }
}

const templateKey = (name: string, language: string) => `${name}::${language}`

export function SequenceEditor({
  initial,
  templates,
  canEdit,
  onSaved,
}: {
  initial: RecoverySettings
  templates: MessageTemplate[]
  canEdit: boolean
  onSaved: (s: RecoverySettings) => void
}) {
  const t = useTranslations('Recovery.sequence')
  const [settings, setSettings] = useState<RecoverySettings>(initial)
  const [saving, setSaving] = useState(false)

  const approved = useMemo(
    () => templates.filter((tpl) => tpl.status === 'APPROVED'),
    [templates],
  )
  const byKey = useMemo(
    () => new Map(approved.map((tpl) => [templateKey(tpl.name, tpl.language ?? 'en_US'), tpl])),
    [approved],
  )

  const patch = (p: Partial<RecoverySettings>) => setSettings((s) => ({ ...s, ...p }))
  const patchStep = (i: number, p: Partial<RecoveryStep>) =>
    setSettings((s) => ({ ...s, steps: s.steps.map((st, j) => (j === i ? { ...st, ...p } : st)) }))

  const addStep = () => {
    const last = settings.steps.at(-1)
    const delay = last ? last.delay_minutes + 1440 : 60
    const first = approved[0]
    const base = first ? defaultStepValues(templateSlots(first)) : { params: [] }
    patch({
      steps: [
        ...settings.steps,
        {
          delay_minutes: delay,
          template_name: first?.name ?? '',
          language: first?.language ?? 'en_US',
          ...base,
        },
      ],
    })
  }

  const chooseTemplate = (i: number, key: string) => {
    const tpl = byKey.get(key)
    if (!tpl) return
    patchStep(i, {
      template_name: tpl.name,
      language: tpl.language ?? 'en_US',
      header_text: undefined,
      button_params: undefined,
      ...defaultStepValues(templateSlots(tpl)),
    })
  }

  const save = async () => {
    setSaving(true)
    try {
      const res = await fetch('/api/recovery/settings', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(settings),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(body.error ?? t('saveFailed'))
        return
      }
      setSettings(body.settings)
      onSaved(body.settings)
      toast.success(t('saved'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>{t('rulesTitle')}</CardTitle>
          <CardDescription>{t('rulesDesc')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <Label>{t('enabled')}</Label>
              <p className="text-xs text-muted-foreground">{t('enabledHint')}</p>
            </div>
            <Switch
              checked={settings.enabled}
              onCheckedChange={(v) => patch({ enabled: v })}
              disabled={!canEdit}
            />
          </div>
          <div className="flex items-center justify-between gap-4">
            <div>
              <Label>{t('consent')}</Label>
              <p className="text-xs text-muted-foreground">{t('consentHint')}</p>
            </div>
            <Switch
              checked={settings.require_marketing_consent}
              onCheckedChange={(v) => patch({ require_marketing_consent: v })}
              disabled={!canEdit}
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="min-cart">{t('minValue')}</Label>
              <Input
                id="min-cart"
                type="number"
                min={0}
                step="0.01"
                value={settings.min_cart_value}
                onChange={(e) => patch({ min_cart_value: Number(e.target.value) || 0 })}
                disabled={!canEdit}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="default-cc">{t('countryCode')}</Label>
              <Input
                id="default-cc"
                inputMode="numeric"
                placeholder="44"
                value={settings.default_country_code ?? ''}
                onChange={(e) =>
                  patch({ default_country_code: e.target.value.replace(/\D/g, '') || null })
                }
                disabled={!canEdit}
              />
              <p className="text-xs text-muted-foreground">{t('countryCodeHint')}</p>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('stepsTitle')}</CardTitle>
          <CardDescription>{t('stepsDesc')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {approved.length === 0 && (
            <p className="rounded-md border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-300">
              {t('noTemplates')}
            </p>
          )}

          {settings.steps.map((step, i) => {
            const tpl = byKey.get(templateKey(step.template_name, step.language))
            const slots = tpl ? templateSlots(tpl) : null
            const { amount, unit } = splitDelay(step.delay_minutes)
            return (
              <div key={i} className="space-y-3 rounded-lg border border-border p-4">
                <div className="flex items-center justify-between">
                  <p className="text-sm font-medium text-foreground">
                    {t('stepLabel', { n: i + 1 })}
                  </p>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={!canEdit}
                    aria-label={t('removeStep')}
                    onClick={() => patch({ steps: settings.steps.filter((_, j) => j !== i) })}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>

                <div className="grid gap-3 sm:grid-cols-[1fr_1fr_2fr]">
                  <div className="space-y-1.5">
                    <Label>{t('sendAfter')}</Label>
                    <Input
                      type="number"
                      min={1}
                      value={amount}
                      disabled={!canEdit}
                      onChange={(e) =>
                        patchStep(i, {
                          delay_minutes: Math.max(1, Math.round(Number(e.target.value) || 0)) * UNIT_MINUTES[unit],
                        })
                      }
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>{t('unit')}</Label>
                    <Select
                      value={unit}
                      disabled={!canEdit}
                      onValueChange={(v) => patchStep(i, { delay_minutes: amount * UNIT_MINUTES[v as Unit] })}
                    >
                      <SelectTrigger className="w-full border-border bg-muted text-foreground">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className="border-border bg-popover">
                        <SelectItem value="minutes">{t('minutes')}</SelectItem>
                        <SelectItem value="hours">{t('hours')}</SelectItem>
                        <SelectItem value="days">{t('days')}</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label>{t('template')}</Label>
                    <Select
                      value={templateKey(step.template_name, step.language)}
                      disabled={!canEdit}
                      onValueChange={(v) => chooseTemplate(i, String(v))}
                    >
                      <SelectTrigger className="w-full border-border bg-muted text-foreground">
                        <SelectValue placeholder={t('chooseTemplate')} />
                      </SelectTrigger>
                      <SelectContent className="border-border bg-popover">
                        {approved.map((a) => (
                          <SelectItem key={a.id} value={templateKey(a.name, a.language ?? 'en_US')}>
                            {a.name} ({a.language ?? 'en_US'})
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                {tpl && (
                  <p className="whitespace-pre-wrap rounded-md bg-muted/50 p-3 text-xs text-muted-foreground">
                    {tpl.body_text}
                  </p>
                )}
                {step.template_name && !tpl && (
                  <p className="text-xs text-amber-400">{t('templateMissing')}</p>
                )}

                {slots?.headerVariable && (
                  <div className="space-y-1.5">
                    <Label>{t('headerValue')}</Label>
                    <Input
                      value={step.header_text ?? ''}
                      disabled={!canEdit}
                      onChange={(e) => patchStep(i, { header_text: e.target.value })}
                    />
                  </div>
                )}

                {slots?.body.map((name, p) => (
                  <div key={name} className="space-y-1.5">
                    <Label>{t('bodyValue', { name })}</Label>
                    <Input
                      value={step.params[p] ?? ''}
                      disabled={!canEdit}
                      onChange={(e) => {
                        const params = [...step.params]
                        while (params.length < slots.body.length) params.push('')
                        params[p] = e.target.value
                        patchStep(i, { params: params.slice(0, slots.body.length) })
                      }}
                    />
                  </div>
                ))}

                {slots?.buttons.map((b) => (
                  <div key={b.index} className="space-y-1.5">
                    <Label>
                      {b.kind === 'url'
                        ? t('urlButtonValue', { label: b.label })
                        : t('codeButtonValue', { label: b.label })}
                    </Label>
                    <Input
                      value={step.button_params?.[String(b.index)] ?? ''}
                      disabled={!canEdit}
                      onChange={(e) =>
                        patchStep(i, {
                          button_params: { ...(step.button_params ?? {}), [String(b.index)]: e.target.value },
                        })
                      }
                    />
                    {b.url && <p className="text-xs text-muted-foreground">{b.url}</p>}
                  </div>
                ))}
              </div>
            )
          })}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <Button
              variant="outline"
              onClick={addStep}
              disabled={!canEdit || settings.steps.length >= MAX_STEPS || approved.length === 0}
            >
              <Plus className="mr-1 h-4 w-4" />
              {t('addStep')}
            </Button>
            <Button onClick={save} disabled={!canEdit || saving}>
              {saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
              {t('save')}
            </Button>
          </div>

          <div className="rounded-md border border-border p-3">
            <p className="mb-2 text-xs font-medium text-muted-foreground">{t('variablesTitle')}</p>
            <div className="flex flex-wrap gap-1.5">
              {RECOVERY_VARIABLES.map((v) => (
                <code key={v} className="rounded bg-muted px-1.5 py-0.5 text-xs text-foreground">
                  {`{{${v}}}`}
                </code>
              ))}
            </div>
            <p className="mt-2 text-xs text-muted-foreground">{t('variablesHint')}</p>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
