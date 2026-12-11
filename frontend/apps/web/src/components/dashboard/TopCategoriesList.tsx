import { useState } from 'react'
import type { WorkspaceAnalyticsCategoryRank } from '@beecount/api-client'
import { Card, CardContent, CardHeader, CardTitle, useT } from '@beecount/ui'

type Rank = WorkspaceAnalyticsCategoryRank

type Variant = 'expense' | 'income'

interface Props {
  ranks: Rank[]
  variant?: Variant
  title?: string
  onClickCategory?: (name: string, categoryId?: string | null, directOnly?: boolean) => void
}

export function TopCategoriesList({ ranks, variant = 'expense', title, onClickCategory }: Props) {
  const t = useT()
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({})
  const top = ranks.slice(0, 5)
  const maxTotal = Math.max(1, ...top.map((r) => r.total))
  // 占比基数:**所有分类总和**(不只 top 5),反映真实分布。如果只用 top 5
  // 的 total 算占比,top 1 永远是 100% 这种数字,信息量 = 0。
  const grandTotal = Math.max(1, ranks.reduce((sum, r) => sum + r.total, 0))

  const fmt = (v: number) =>
    v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const fmtPct = (v: number) => {
    // < 1% 显示 "<1%",避免 "0.4%" 之类极小看着像 0
    if (v < 1) return v < 0.05 ? '0%' : '<1%'
    return `${Math.round(v)}%`
  }

  const isExpense = variant === 'expense'
  const barClass = isExpense
    ? 'bg-gradient-to-r from-expense/70 to-expense group-hover:from-expense group-hover:to-expense/90'
    : 'bg-gradient-to-r from-income/70 to-income group-hover:from-income group-hover:to-income/90'
  const defaultTitle = isExpense ? t('home.topCat.expenseTitle') : t('home.topCat.incomeTitle')
  const emptyLabel = isExpense ? t('home.topCat.empty.expense') : t('home.topCat.empty.income')

  return (
    <Card className="bc-panel overflow-hidden">
      <CardHeader>
        <CardTitle className="text-base">{title || defaultTitle}</CardTitle>
      </CardHeader>
      <CardContent>
        {top.length === 0 ? (
          <div className="flex h-32 items-center justify-center text-xs text-muted-foreground">
            {emptyLabel}
          </div>
        ) : (
          <ul className="space-y-2.5">
            {top.map((r, i) => {
              // 进度条用 maxTotal 归一化(Top 1 = 满条 = 视觉锚点);
              // 占比文字用 grandTotal 归一化(反映真实份额)。
              const rowKey = r.category_id || r.category_name
              const barPct = (r.total / maxTotal) * 100
              const sharePct = (r.total / grandTotal) * 100
              const subs = r.sub_categories || []
              const directTotal = r.direct_total ?? 0
              const directCount = r.direct_tx_count ?? 0
              const hasBreakdown = subs.length > 0
              const isExpanded = Boolean(expandedKeys[rowKey])
              const showUnspecified = hasBreakdown && directTotal > 0
              return (
                <li key={rowKey} className="space-y-1.5">
                  <div
                    className={`group ${onClickCategory ? 'cursor-pointer' : ''}`}
                    onClick={() => onClickCategory?.(r.category_name, r.category_id ?? null, false)}
                  >
                    <div className="flex items-center justify-between text-sm">
                      <span className="inline-flex min-w-0 items-center gap-2">
                        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-muted text-[10px] font-semibold">
                          {i + 1}
                        </span>
                        <span className="truncate font-medium">
                          {r.category_name || t('home.topCat.uncategorized')}
                        </span>
                        <span className="shrink-0 text-[11px] text-muted-foreground">
                          {r.tx_count} {t('home.topCat.countUnit')}
                        </span>
                        {hasBreakdown ? (
                          <button
                            type="button"
                            aria-expanded={isExpanded}
                            aria-label={t('detail.category.subcategories')}
                            onClick={(e) => {
                              e.stopPropagation()
                              setExpandedKeys((prev) => ({
                                ...prev,
                                [rowKey]: !prev[rowKey],
                              }))
                            }}
                            className="inline-flex h-5 items-center rounded px-1 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                          >
                            {isExpanded ? '▾' : '▸'}
                          </button>
                        ) : null}
                      </span>
                      <span className="inline-flex shrink-0 items-baseline gap-1.5 font-mono tabular-nums">
                        <span className="text-sm">{fmt(r.total)}</span>
                        <span className="text-[11px] text-muted-foreground">
                          {fmtPct(sharePct)}
                        </span>
                      </span>
                    </div>
                    <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-muted/50">
                      <div
                        className={`h-full rounded-full transition-all ${barClass}`}
                        style={{ width: `${barPct}%` }}
                      />
                    </div>
                  </div>
                  {hasBreakdown && isExpanded ? (
                    <ul className="ml-6 space-y-1 border-l border-border/60 pl-3 text-xs">
                      {subs.map((sub) => {
                        const subPct = r.total > 0 ? (sub.total / r.total) * 100 : 0
                        return (
                          <li
                            key={`${rowKey}:sub:${sub.category_id || sub.category_name}`}
                            className={`flex items-center justify-between gap-2 rounded px-1.5 py-0.5 text-muted-foreground ${
                              onClickCategory ? 'cursor-pointer hover:bg-muted/50 hover:text-foreground' : ''
                            }`}
                            onClick={() =>
                              onClickCategory?.(sub.category_name, sub.category_id ?? null, false)
                            }
                          >
                            <span className="inline-flex min-w-0 items-center gap-1.5">
                              <span className="truncate">{sub.category_name}</span>
                              <span className="shrink-0 text-[10px] opacity-75">
                                {sub.tx_count} {t('home.topCat.countUnit')}
                              </span>
                            </span>
                            <span className="inline-flex shrink-0 items-baseline gap-1.5 font-mono tabular-nums">
                              <span>{fmt(sub.total)}</span>
                              <span className="text-[10px] opacity-75">{fmtPct(subPct)}</span>
                            </span>
                          </li>
                        )
                      })}
                      {showUnspecified ? (
                        <li
                          key={`${rowKey}:direct`}
                          className={`flex items-center justify-between gap-2 rounded px-1.5 py-0.5 text-muted-foreground ${
                            onClickCategory ? 'cursor-pointer hover:bg-muted/50 hover:text-foreground' : ''
                          }`}
                          onClick={() =>
                            onClickCategory?.(r.category_name, r.category_id ?? null, true)
                          }
                        >
                          <span className="inline-flex min-w-0 items-center gap-1.5">
                            <span className="truncate italic">
                              {t('analytics.category.unspecified')}
                            </span>
                            <span className="shrink-0 text-[10px] opacity-75">
                              {directCount} {t('home.topCat.countUnit')}
                            </span>
                          </span>
                          <span className="inline-flex shrink-0 items-baseline gap-1.5 font-mono tabular-nums">
                            <span>{fmt(directTotal)}</span>
                            <span className="text-[10px] opacity-75">
                              {fmtPct(r.total > 0 ? (directTotal / r.total) * 100 : 0)}
                            </span>
                          </span>
                        </li>
                      ) : null}
                    </ul>
                  ) : null}
                </li>
              )
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}
