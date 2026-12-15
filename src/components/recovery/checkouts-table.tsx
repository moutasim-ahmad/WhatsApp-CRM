'use client'

import { useTranslations } from 'next-intl'
import { Badge } from '@/components/ui/badge'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { formatMoney } from '@/lib/recovery/variables'
import { SKIP_REASONS, type CheckoutListRow } from './types'

const STATUS_CLASS: Record<CheckoutListRow['status'], string> = {
  pending: 'border-slate-500/30 bg-slate-500/10 text-muted-foreground',
  contacted: 'border-blue-500/30 bg-blue-500/10 text-blue-400',
  recovered: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400',
  exhausted: 'border-amber-500/30 bg-amber-500/10 text-amber-400',
  skipped: 'border-slate-500/30 bg-slate-500/10 text-muted-foreground',
}

export const STATUS_FILTERS = ['all', 'pending', 'contacted', 'recovered', 'exhausted', 'skipped'] as const
export type StatusFilter = (typeof STATUS_FILTERS)[number]

export function CheckoutsTable({
  rows,
  filter,
  onFilterChange,
}: {
  rows: CheckoutListRow[]
  filter: StatusFilter
  onFilterChange: (f: StatusFilter) => void
}) {
  const t = useTranslations('Recovery')

  const detail = (r: CheckoutListRow): string => {
    if (r.status === 'recovered' && r.recovered_amount != null) {
      return t('table.recoveredFor', {
        amount: formatMoney(Number(r.recovered_amount), r.currency),
      })
    }
    if (r.skip_reason && (SKIP_REASONS as readonly string[]).includes(r.skip_reason)) {
      return t(`skip.${r.skip_reason as (typeof SKIP_REASONS)[number]}`)
    }
    if (r.last_error) return r.last_error
    if (r.next_run_at && (r.status === 'pending' || r.status === 'contacted')) {
      return t('table.nextAt', { date: new Date(r.next_run_at) })
    }
    return ''
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-end">
        <Select value={filter} onValueChange={(v) => onFilterChange(v as StatusFilter)}>
          <SelectTrigger className="w-44 border-border bg-muted text-foreground">
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="border-border bg-popover">
            {STATUS_FILTERS.map((f) => (
              <SelectItem key={f} value={f}>
                {f === 'all' ? t('table.filterAll') : t(`status.${f}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {rows.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
          {t('table.empty')}
        </p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('table.customer')}</TableHead>
                <TableHead>{t('table.phone')}</TableHead>
                <TableHead className="text-right">{t('table.value')}</TableHead>
                <TableHead>{t('table.status')}</TableHead>
                <TableHead className="text-right">{t('table.messages')}</TableHead>
                <TableHead>{t('table.detail')}</TableHead>
                <TableHead>{t('table.created')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell>
                    <div className="font-medium text-foreground">
                      {r.customer_name || r.email || '—'}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {r.source === 'shopify' ? 'Shopify' : 'API'}
                    </div>
                  </TableCell>
                  <TableCell className="tabular-nums">{r.phone || '—'}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatMoney(Number(r.total_price), r.currency)}
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline" className={STATUS_CLASS[r.status]}>
                      {t(`status.${r.status}`)}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{r.messages_sent}</TableCell>
                  <TableCell className="max-w-72 truncate text-xs text-muted-foreground" title={detail(r)}>
                    {detail(r)}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                    {new Date(r.created_at).toLocaleString()}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  )
}
