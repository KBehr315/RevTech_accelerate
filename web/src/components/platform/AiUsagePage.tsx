import { useState } from 'react'
import { Download } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input, Label } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorText, PageHeader } from '@/components/common/PageHeader'
import { useAiUsage } from '@/hooks/usePlatform'
import type { AiUsageRow } from '@/types/domain'

const monthOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
/** The last day of a YYYY-MM month, as YYYY-MM-DD. */
const lastDay = (month: string) => {
  const [y, m] = month.split('-').map(Number)
  return `${month}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`
}
const number = (n: number) => Number(n).toLocaleString()

/**
 * AI use by month, client and AI service, for invoicing clients RevTech pays
 * for (ai_usage_report, 00113). Usage only: cost comes from the AI company's bill.
 */
export function AiUsagePage() {
  const now = new Date()
  const [from, setFrom] = useState(monthOf(new Date(now.getFullYear(), now.getMonth() - 2, 1)))
  const [to, setTo] = useState(monthOf(now))
  const { data: rows, isLoading, error } = useAiUsage(`${from}-01`, lastDay(to))

  const total = (key: 'calls' | 'input_tokens' | 'output_tokens') => (rows ?? []).reduce((sum, r) => sum + Number(r[key]), 0)

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="AI usage"
        description="How much each client used AI each month, and on whose account. Use it to rebill clients RevTech pays for. Tokens are how AI companies measure use: roughly ¾ of a word each. Months are in UTC."
        actions={
          <Button variant="outline" disabled={!rows?.length} onClick={() => rows && downloadCsv(rows, from, to)}>
            <Download className="h-4 w-4" aria-hidden />
            Download spreadsheet (CSV)
          </Button>
        }
      />

      <div className="flex flex-wrap items-end gap-4">
        <div className="flex flex-col gap-1">
          <Label htmlFor="usage-from">From</Label>
          <Input id="usage-from" type="month" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} className="w-44" />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="usage-to">To</Label>
          <Input id="usage-to" type="month" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} className="w-44" />
        </div>
      </div>

      <Card>
        <CardContent className="overflow-x-auto p-0">
          {isLoading && <Skeleton className="m-4 h-24" />}
          <ErrorText error={error} />
          {rows?.length === 0 && <p className="p-4 text-sm text-slate-500">No AI use in these months.</p>}
          {!!rows?.length && (
            <table className="w-full text-sm">
              <thead className="bg-surface-muted text-left text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-2 font-medium">Month</th>
                  <th className="px-4 py-2 font-medium">Client</th>
                  <th className="px-4 py-2 font-medium">AI service</th>
                  <th className="px-4 py-2 text-right font-medium">Requests</th>
                  <th className="px-4 py-2 text-right font-medium">Didn't finish</th>
                  <th className="px-4 py-2 text-right font-medium">Tokens in</th>
                  <th className="px-4 py-2 text-right font-medium">Tokens out</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((r, i) => (
                  <tr key={i}>
                    <td className="px-4 py-2 text-slate-600">{r.month}</td>
                    <td className="px-4 py-2">
                      <span className="font-medium text-slate-900">{r.client_name}</span>{' '}
                      {r.client_id && (
                        <Badge variant={r.ai_billing === 'client' ? 'warning' : 'neutral'}>
                          {r.ai_billing === 'client' ? 'Pays its own' : 'RevTech rebills'}
                        </Badge>
                      )}
                    </td>
                    <td className="px-4 py-2 text-slate-700">
                      {r.provider_name}
                      {r.provider_owner && <span className="block text-xs text-slate-500">{r.provider_owner}'s account</span>}
                    </td>
                    <td className="px-4 py-2 text-right tabular-nums">{number(r.calls)}</td>
                    <td className="px-4 py-2 text-right tabular-nums text-slate-500">{number(r.not_succeeded)}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{number(r.input_tokens)}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{number(r.output_tokens)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="border-t-2 border-border font-medium">
                <tr>
                  <td className="px-4 py-2" colSpan={3}>
                    Total
                  </td>
                  <td className="px-4 py-2 text-right tabular-nums">{number(total('calls'))}</td>
                  <td />
                  <td className="px-4 py-2 text-right tabular-nums">{number(total('input_tokens'))}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{number(total('output_tokens'))}</td>
                </tr>
              </tfoot>
            </table>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

function downloadCsv(rows: AiUsageRow[], from: string, to: string) {
  const header = ['Month', 'Client', 'Who pays', 'AI service', "Service's account", 'Requests', 'Succeeded', "Didn't finish", 'Tokens in', 'Tokens out']
  const cell = (v: unknown) => {
    const s = String(v ?? '')
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const lines = [
    header,
    ...rows.map((r) => [
      r.month,
      r.client_name,
      r.ai_billing === 'client' ? 'Client' : 'RevTech',
      r.provider_name,
      r.provider_owner ?? '',
      r.calls,
      r.succeeded,
      r.not_succeeded,
      r.input_tokens,
      r.output_tokens,
    ]),
  ].map((line) => line.map(cell).join(','))
  const url = URL.createObjectURL(new Blob([lines.join('\r\n')], { type: 'text/csv' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `AI usage ${from} to ${to}.csv`
  link.click()
  URL.revokeObjectURL(url)
}
