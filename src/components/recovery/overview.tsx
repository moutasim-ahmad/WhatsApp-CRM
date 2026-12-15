'use client'

import { useTranslations } from 'next-intl'
import { Card, CardContent } from '@/components/ui/card'
import { formatMoney } from '@/lib/recovery/variables'
import type { RecoveryStats } from './types'

function Tile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Card>
      <CardContent className="space-y-1 p-4">
        <p className="text-xs font-medium text-muted-foreground">{label}</p>
        <p className="text-2xl font-semibold tabular-nums text-foreground">{value}</p>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </CardContent>
    </Card>
  )
}

export function RecoveryOverview({
  stats,
  currency,
}: {
  stats: RecoveryStats | null
  currency: string | null
}) {
  const t = useTranslations('Recovery.stats')
  const s = stats ?? {
    total: 0,
    messaged: 0,
    recovered: 0,
    recovered_after_message: 0,
    abandoned_value: 0,
    recovered_value: 0,
  }
  const rate = s.messaged ? Math.round((s.recovered_after_message / s.messaged) * 100) : 0

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">{t('last30')}</p>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Tile
          label={t('abandoned')}
          value={String(s.total)}
          hint={formatMoney(Number(s.abandoned_value), currency)}
        />
        <Tile label={t('messaged')} value={String(s.messaged)} />
        <Tile
          label={t('recovered')}
          value={String(s.recovered_after_message)}
          hint={t('recoveredTotal', { count: s.recovered })}
        />
        <Tile label={t('rate')} value={`${rate}%`} />
        <Tile
          label={t('recoveredValue')}
          value={formatMoney(Number(s.recovered_value), currency)}
        />
      </div>
    </div>
  )
}
