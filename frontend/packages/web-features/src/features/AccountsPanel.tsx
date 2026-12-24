import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle } from 'lucide-react'

import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  EmptyState,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  useT
} from '@beecount/ui'

import type { ReadAccount } from '@beecount/api-client'

import { Amount } from '../components/Amount'
import { CurrencySelectorTrigger } from '../components/CurrencySelector'
import type { AccountForm } from '../forms'
import { accountDefaults } from '../forms'
import {
  accountBalance,
  creditCardAmounts,
  type AssetGroup,
  type AssetSummary,
  computeCurrencySummary,
  isCountedInTotal,
  LIABILITY_TYPES,
  splitByCurrency
} from '../lib/assetAggregation'
import {
  formatCreditCycleRange,
  type CreditCardStatement
} from '../lib/creditCardStatement'
import { useSingleFlight } from '../lib/singleFlight'


type MobileStyleAssetsProps = {
  /** 按币种切分后的汇总(每币种各自 summary + 构成饼图)。单币种时只有 1 条。 */
  byCurrency: CurrencyBucket[]
  /** 底部分组列表:跨币种按类型分组,每组小计按币种拆。 */
  listGroups: AssetGroup[]
  /** 账户隐藏(issue #240):已隐藏的账户原始行,渲染在所有在用分组之后的
   *  「已隐藏」折叠分区里;不参与 byCurrency/listGroups 的分组展示。 */
  hiddenRows: ReadAccount[]
  canManage: boolean
  onEdit: (row: ReadAccount) => void
  onDelete?: (row: ReadAccount) => void
  onAdjustBalance?: (row: ReadAccount) => void
  /** 点卡片（非编辑/删除按钮）：外层用来打开"账户详情+交易列表"弹窗。 */
  onClickAccount?: (row: ReadAccount) => void
  /** "新建账户"按钮回调 — 渲染在 stats 卡片下方,跟分组列表之间。 */
  onCreate?: () => void
  /** true 时跳过多币种「每币种一张卡」网格区(折算汇总视图接管了多币种展示);
   *  账户列表/新建按钮等其余内容照常。缺省 false —— 其它调用方零影响。 */
  hideCurrencyCards?: boolean
  /** 账户隐藏(issue #240):底部「已隐藏」分区里,每张隐藏卡的快捷「恢复」
   *  按钮回调(不经编辑弹窗,直接 PATCH hidden=false)。不传则不渲染该按钮。 */
  onRestore?: (row: ReadAccount) => void
  /** 信用卡本期账单派生摘要表(按 account.id 索引),供信用卡卡片展示本期应还与还款倒计时。 */
  creditStatements?: Record<string, CreditCardStatement>
}

/**
 * 对齐 mobile accounts_page.dart 的展示：顶部是净值 hero（资产/负债/净值）+
 * 下面分类型折叠分组。每个分组是一个带左色带的 section，里面 row 是横向
 * 卡片：左侧 emoji 类型图标 + 账户名，右侧金额。跟 mobile 上的 ListTile 风格
 * 一致，和标签页的小卡片网格做出明显区分。
 */
function MobileStyleAssets({
  byCurrency,
  listGroups,
  hiddenRows,
  canManage,
  onEdit,
  onDelete,
  onAdjustBalance,
  onClickAccount,
  onCreate,
  hideCurrencyCards = false,
  onRestore,
  creditStatements
}: MobileStyleAssetsProps) {
  const t = useT()
  // 多币种 → 每币种一张卡;单币种 → 维持原 hero + 饼图。底部列表小计是否带币种
  // 符号也跟这个走(多币种才需要符号消歧)。
  const multiCurrency = byCurrency.length > 1
  const single = byCurrency[0]
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const toggle = (type: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(type)) next.delete(type)
      else next.add(type)
      return next
    })

  return (
    <div className="space-y-4">
      {/* 第一行的资产概览(单币种 hero+饼图 / 多币种每币种一张卡)。
          hideCurrencyCards=true 时整块跳过 —— 上层资产页统一用「折算汇总卡」
          接管净值/资产负债/构成展示(单币种亦然),这里只剩账户列表 + 新建按钮,
          避免与汇总卡重复出 hero / 构成。缺省 false 时维持原样(其它调用方零影响)。 */}
      {hideCurrencyCards ? null : multiCurrency ? (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {byCurrency.map((entry) => (
            <CurrencyAssetCard key={entry.currency} entry={entry} />
          ))}
        </div>
      ) : single ? (
        <div className="grid gap-3 lg:grid-cols-[1.1fr_1fr]">
          <AssetsSummaryHero summary={single.summary} currency={single.currency} />
          <AssetsCompositionMini
            groups={single.groups}
            currency={single.currency}
          />
        </div>
      ) : null}

      {onCreate ? (
        <div className="flex items-center justify-end">
          <Button size="sm" disabled={!canManage} onClick={onCreate}>
            {t('accounts.button.create')}
          </Button>
        </div>
      ) : null}

      {/* 下面是 4 大分组 + 真实卡片风格的子项列表 */}
      <div className="space-y-5">
        {ACCOUNT_TYPE_GROUPS.map((majorGroup) => {
          const memberGroups = listGroups.filter((group) =>
            (majorGroup.types as readonly string[]).includes(group.type)
          )
          if (memberGroups.length === 0) return null
          const majorAccountCount = memberGroups.reduce((sum, g) => sum + g.rows.length, 0)
          const majorHasExcluded = memberGroups.some((g) =>
            g.rows.some((r) => !isCountedInTotal(r))
          )
          return (
            <div key={majorGroup.id} className="space-y-3">
              <div className="flex items-center justify-between gap-2 px-1">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    {t(majorGroup.labelKey)}
                  </span>
                  <span className="rounded-full bg-muted/60 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                    {majorAccountCount}
                  </span>
                  {majorHasExcluded ? (
                    <span className="rounded bg-amber-500/15 px-1.5 py-[1px] text-[10px] font-medium text-amber-700 dark:text-amber-300">
                      {t('accounts.excludeFromTotal.groupHasExcluded')}
                    </span>
                  ) : null}
                </div>
              </div>
              <div className="space-y-3">
                {memberGroups.map((group) => {
                  const isCollapsed = collapsed.has(group.type)
                  const groupHasExcluded = group.rows.some((r) => !isCountedInTotal(r))
                  return (
                    <div
                      key={group.type}
                      className="overflow-hidden rounded-2xl border border-border/50 bg-card/60"
                    >
                      <button
                        type="button"
                        onClick={() => toggle(group.type)}
                        className="relative flex w-full items-center justify-between gap-3 overflow-hidden px-5 py-3.5 text-left transition-colors hover:bg-muted/20"
                      >
                        <div
                          className="pointer-events-none absolute inset-x-0 top-0 h-[3px]"
                          style={{ background: group.color }}
                          aria-hidden
                        />
                        <div className="relative flex items-center gap-3">
                          <div
                            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
                            style={{ background: `${group.color}18`, border: `1px solid ${group.color}40` }}
                          >
                            <TypeIcon type={group.type} size={24} />
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-[15px] font-semibold">{group.label}</span>
                              <span className="rounded-full bg-muted/60 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                                {group.rows.length}
                              </span>
                              {group.isLiability ? (
                                <span className="rounded-md border border-destructive/40 bg-destructive/10 px-1.5 py-0.5 text-[10px] leading-none text-destructive">
                                  {t('accounts.badge.liability')}
                                </span>
                              ) : null}
                              {groupHasExcluded ? (
                                <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] leading-none text-muted-foreground">
                                  {t('accounts.excludeFromTotal.groupHasExcluded')}
                                </span>
                              ) : null}
                            </div>
                            <div className="mt-0.5 text-[11px] text-muted-foreground">
                              {group.isLiability ? t('accounts.totalOwed') : t('accounts.totalBalance')}
                            </div>
                          </div>
                        </div>
                        <div className="relative flex items-center gap-3">
                          {/* 小计按币种逐条展示 —— 单币种 1 条(同原样);该组跨币种时各币种
                              一行,绝不相加。多币种页统一带币种符号消歧。 */}
                          <div className="flex flex-col items-end gap-0.5">
                            {group.subtotals.map((st) => (
                              <Amount
                                key={st.currency}
                                value={group.isLiability ? Math.abs(st.value) : st.value}
                                currency={st.currency}
                                showCurrency={multiCurrency}
                                size={group.subtotals.length > 1 ? 'md' : 'xl'}
                                bold
                                tone={group.isLiability ? 'negative' : 'default'}
                              />
                            ))}
                          </div>
                          <span
                            className={`text-xl text-muted-foreground transition-transform ${
                              isCollapsed ? '' : 'rotate-90'
                            }`}
                            aria-hidden
                          >
                            ›
                          </span>
                        </div>
                      </button>
                      {!isCollapsed ? (
                        <div className="grid gap-2 p-3 pt-0 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
                          {group.rows.map((row) => (
                            <BankCardTile
                              key={row.id}
                              row={row}
                              color={group.color}
                              isLiability={group.isLiability}
                              canManage={canManage}
                              onEdit={() => onEdit(row)}
                              onDelete={onDelete ? () => onDelete(row) : undefined}
                              onAdjustBalance={
                                onAdjustBalance ? () => onAdjustBalance(row) : undefined
                              }
                              onClick={onClickAccount ? () => onClickAccount(row) : undefined}
                              creditStatement={creditStatements?.[row.id] ?? null}
                            />
                          ))}
                        </div>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            </div>
          )
        })}
      </div>

      {/* 账户隐藏(issue #240):所有在用分组之后,「已隐藏」折叠分区(默认折叠)。
          净资产/资产构成(上面的 hero + 饼图)已按 D1 用全量 rows 计算,不受此分区影响。 */}
      <HiddenAccountsSection
        rows={hiddenRows}
        canManage={canManage}
        onEdit={onEdit}
        onAdjustBalance={onAdjustBalance}
        onRestore={onRestore}
        onClickAccount={onClickAccount}
      />
    </div>
  )
}

/**
 * 「已隐藏」分区 —— 置于所有在用分组之后,默认折叠;分区头露 count + 按币种
 * 小计(对账用,不跨币种相加)。行内弱化展示(降不透明度),点行名进详情看历史,
 * 「恢复」按钮直接 PATCH hidden=false 回到在用分区(不经编辑弹窗)。
 */
function HiddenAccountsSection({
  rows,
  canManage,
  onEdit,
  onAdjustBalance,
  onRestore,
  onClickAccount
}: {
  rows: ReadAccount[]
  canManage: boolean
  onEdit: (row: ReadAccount) => void
  onAdjustBalance?: (row: ReadAccount) => void
  onRestore?: (row: ReadAccount) => void
  onClickAccount?: (row: ReadAccount) => void
}) {
  const t = useT()
  const [collapsed, setCollapsed] = useState(true)

  if (rows.length === 0) return null

  // 小计按币种分别累加,绝不跨币种相加(与 computeTypeGroups 同口径)。
  const byCurrency = new Map<string, number>()
  for (const row of rows) {
    const cur = (row.currency || 'CNY').toUpperCase()
    byCurrency.set(cur, (byCurrency.get(cur) ?? 0) + accountBalance(row))
  }
  const subtotals = [...byCurrency.entries()]
  const sortedRows = rows.slice().sort((a, b) => a.name.localeCompare(b.name))

  return (
    <div className="overflow-hidden rounded-2xl border border-dashed border-border/50 bg-muted/10">
      <button
        type="button"
        onClick={() => setCollapsed((prev) => !prev)}
        className="flex w-full items-center justify-between gap-3 px-5 py-3 text-left transition-colors hover:bg-muted/20"
      >
        <span className="text-[13px] font-medium text-muted-foreground">
          {t('accounts.hidden.sectionTitle', { count: rows.length })}
        </span>
        <div className="flex items-center gap-3">
          <div className="flex flex-col items-end gap-0.5">
            {subtotals.map(([cur, value]) => (
              <Amount
                key={cur}
                value={value}
                currency={cur}
                showCurrency={subtotals.length > 1}
                size="sm"
                className="text-muted-foreground"
              />
            ))}
          </div>
          <span
            className={`text-lg text-muted-foreground transition-transform ${
              collapsed ? '' : 'rotate-90'
            }`}
            aria-hidden
          >
            ›
          </span>
        </div>
      </button>
      {!collapsed ? (
        <div className="divide-y divide-border/40 border-t border-border/40">
          {sortedRows.map((row) => (
            <div
              key={row.id}
              className="flex items-center justify-between gap-3 px-5 py-2.5 opacity-70 transition-opacity hover:opacity-100"
            >
              <button
                type="button"
                onClick={() => onClickAccount?.(row)}
                className="flex min-w-0 flex-1 items-center gap-2 text-left"
              >
                <TypeIcon type={row.account_type || 'other'} size={20} />
                <span className="truncate text-sm">{row.name}</span>
                <span className="shrink-0 rounded bg-muted px-1 py-[1px] text-[9px] font-medium uppercase tracking-wide text-muted-foreground">
                  {t('accounts.hidden.badge')}
                </span>
                {!isCountedInTotal(row) ? (
                  <span className="shrink-0 rounded bg-muted px-1 py-[1px] text-[9px] font-medium text-muted-foreground">
                    {t('accounts.excludeFromTotal.badge')}
                  </span>
                ) : null}
              </button>
              <div className="flex shrink-0 items-center gap-2">
                <Amount
                  value={accountBalance(row)}
                  currency={row.currency || 'CNY'}
                  size="sm"
                  className="text-muted-foreground"
                />
                {onAdjustBalance ? (
                  <button
                    type="button"
                    disabled={!canManage}
                    onClick={() => onAdjustBalance(row)}
                    className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline disabled:pointer-events-none disabled:opacity-40"
                  >
                    {t('accounts.button.adjustBalance')}
                  </button>
                ) : null}
                <button
                  type="button"
                  disabled={!canManage}
                  onClick={() => onEdit(row)}
                  className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline disabled:pointer-events-none disabled:opacity-40"
                >
                  {t('common.edit')}
                </button>
                {onRestore ? (
                  <button
                    type="button"
                    disabled={!canManage}
                    onClick={() => onRestore(row)}
                    className="rounded-md border border-primary/40 px-2 py-1 text-xs font-medium text-primary hover:bg-primary/10 disabled:pointer-events-none disabled:opacity-40"
                  >
                    {t('accounts.hidden.restore')}
                  </button>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/**
 * 资产总览 hero：大号净值 + 资产 / 负债两行。跟 overview 页的 OverviewHero
 * 区别在于不接 period income/expense，只展示 account 聚合后的静态净值。
 */
function AssetsSummaryHero({
  summary,
  currency
}: {
  summary: AssetSummary
  currency: string
}) {
  const t = useT()
  return (
    <div className="relative overflow-hidden rounded-2xl border border-primary/30">
      <div
        className="pointer-events-none absolute inset-0 bg-gradient-to-br from-primary/20 via-primary/5 to-transparent"
        aria-hidden
      />
      <div
        className="pointer-events-none absolute -right-16 -top-16 h-56 w-56 rounded-full bg-primary/25 blur-3xl"
        aria-hidden
      />
      <div className="relative p-6">
        <div className="text-[10px] font-semibold uppercase tracking-[0.22em] text-muted-foreground">
          {t('accounts.netWorth')}
        </div>
        <Amount
          value={summary.netWorth}
          currency={currency}
          size="4xl"
          bold
          showCurrency
          tone={summary.netWorth >= 0 ? 'positive' : 'negative'}
          className="mt-2 block font-black tracking-tight"
        />
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 px-3 py-2">
            <div className="text-[10px] uppercase tracking-wider text-emerald-600/80 dark:text-emerald-400/80">
              {t('accounts.assets')}
            </div>
            <Amount
              value={summary.assetTotal}
              currency={currency}
              size="xl"
              bold
              showCurrency
              tone="positive"
              className="mt-0.5 block"
            />
          </div>
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/5 px-3 py-2">
            <div className="text-[10px] uppercase tracking-wider text-rose-600/80 dark:text-rose-400/80">
              {t('accounts.liabilities')}
            </div>
            <Amount
              value={Math.abs(summary.liabilityTotal)}
              currency={currency}
              size="xl"
              bold
              showCurrency
              tone="negative"
              className="mt-0.5 block"
            />
          </div>
        </div>
      </div>
    </div>
  )
}

/**
 * 资产构成迷你饼图：基于分组的 color + subtotal，不引第三方图表库，纯 SVG
 * conic-gradient 做分段圆环 + 左侧 legend。够快、够轻、跟配色系统一致。
 */
export function AssetsCompositionMini({
  groups,
  currency,
  showCurrency = false,
  embedded = false,
  title,
  approx = false
}: {
  groups: AssetGroup[]
  currency: string
  /** 中心总额是否带币种符号(多币种卡内需要,单币种页保持原样不带)。 */
  showCurrency?: boolean
  /** 嵌在币种卡里时去掉自身的边框/卡片底色,避免双层卡片。 */
  embedded?: boolean
  /** 标题文案覆盖,缺省走 accounts.composition(折算汇总视图传"资产构成(折X)")。 */
  title?: string
  /** true 时中心合计金额前加「≈」前缀,用于折算汇总视图;分币种卡(原币)不传,缺省 false。 */
  approx?: boolean
}) {
  const t = useT()
  const data = groups.map((g) => ({
    type: g.type,
    label:
      g.type === 'credit_card'
        ? t('accounts.credit.overpayment')
        : g.type === 'loan'
          ? t('accounts.loan.overpayment')
          : g.label,
    color: g.color,
    value: g.positiveAssetTotal ?? (!g.isLiability ? Math.max(g.subtotals.reduce((s, x) => s + x.value, 0), 0) : 0)
  })).filter((g) => g.value > 0)
  const negativeAssets = groups.reduce((sum, g) => sum + (g.negativeAssetTotal ?? 0), 0)
  const assetTotal = data.reduce((s, d) => s + d.value, 0)
  const total = assetTotal > 0 ? assetTotal : 1
  // conic-gradient 分段
  let acc = 0
  const stops: string[] = []
  for (const d of data) {
    const start = (acc / total) * 100
    acc += d.value
    const end = (acc / total) * 100
    stops.push(`${d.color} ${start.toFixed(3)}% ${end.toFixed(3)}%`)
  }
  const gradient = stops.length > 0
    ? `conic-gradient(from -90deg, ${stops.join(',')})`
    : 'hsl(var(--muted))'

  return (
    <div
      className={
        embedded
          ? 'px-5 pb-5'
          : 'overflow-hidden rounded-2xl border border-border/50 bg-card/80 p-5'
      }
    >
      <div className="mb-3 text-[10px] font-semibold uppercase tracking-[0.22em] text-muted-foreground">
        {title ?? t('accounts.composition')}
      </div>
      {negativeAssets < 0 ? <p className="mb-2 text-[11px] text-muted-foreground">
        {t('accounts.negativeAssets', { value: negativeAssets.toFixed(2) })}</p> : null}
      {data.length === 0 ? (
        <div className="flex h-40 items-center justify-center text-xs text-muted-foreground">
          {t('accounts.empty.noData')}
        </div>
      ) : (
        <div className="flex items-center gap-5">
          {/* 环 */}
          <div className="relative h-36 w-36 shrink-0">
            <div
              className="absolute inset-0 rounded-full"
              style={{ background: gradient }}
              aria-hidden
            />
            {/* 内白（跟随卡片背景）掏出甜甜圈 */}
            <div className="absolute inset-[18%] rounded-full bg-card" aria-hidden />
            <div className="absolute inset-0 flex flex-col items-center justify-center">
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
                {t('accounts.positiveAssets')}
              </div>
              <div className="mt-0.5 flex items-baseline gap-0.5">
                {approx ? (
                  <span className="font-mono text-[10px] text-muted-foreground">≈</span>
                ) : null}
                <Amount
                  value={assetTotal}
                  currency={currency}
                  showCurrency={showCurrency}
                  size="md"
                  bold
                />
              </div>
            </div>
          </div>
          {/* legend */}
          <ul className="min-w-0 flex-1 space-y-1.5">
            {data.map((d) => {
              const pct = assetTotal > 0 ? (d.value / assetTotal) * 100 : 0
              return (
                <li key={d.type} className="flex items-center gap-2 text-xs">
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-sm"
                    style={{ background: d.color }}
                  />
                  <span className="flex-1 truncate">{d.label}</span>
                  <span className="font-mono tabular-nums text-muted-foreground">
                    {pct.toFixed(1)}%
                  </span>
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </div>
  )
}

/**
 * 单个账户的"银行卡"风格卡片：渐变底 + 装饰花纹。布局对齐 mobile
 * `_AccountCard`：
 *  - 顶部：类型图标 + 账户名（含交易笔数）+ 不计入 pill + 币种 pill + 操作入口。
 *  - 正文：全账户统一流水模型
 *      - 信用卡：账期应还 / 额度 / 欠款或溢缴。
 *      - 贷款：单行大号「当前欠款 / 贷款溢缴款」。
 *      - 其余 12 类资产账户：余额 / 收入 / 支出 三列（无 stats 时回退单余额）。
 */
type AccountStats = {
  tx_count?: number | null
  balance?: number | null
  income_total?: number | null
  expense_total?: number | null
}

function BankCardTile({
  row,
  color,
  isLiability,
  canManage,
  onEdit,
  onAdjustBalance,
  onDelete,
  onClick,
  creditStatement
}: {
  row: ReadAccount & AccountStats
  color: string
  isLiability: boolean
  canManage: boolean
  onEdit: () => void
  onAdjustBalance?: () => void
  onDelete?: () => void
  onClick?: () => void
  creditStatement?: CreditCardStatement | null
}) {
  const t = useT()
  const currency = row.currency || 'CNY'
  const accountType = row.account_type || 'other'
  const isLoan = accountType === 'loan'
  const hasStats =
    row.balance !== null &&
    row.balance !== undefined &&
    typeof row.balance === 'number'
  // 展示余额：优先用 stats.balance（考虑所有交易后的结果），否则 initial_balance。
  const displayBalance = hasStats ? (row.balance as number) : row.initial_balance ?? 0
  // 贷款账户：欠款显示正数绝对值；超额还本/溢缴（> 0）显示溢缴款正值。
  const loanOverpayment = isLoan && displayBalance > 0
  const loanDisplayValue = loanOverpayment ? displayBalance : Math.abs(displayBalance)
  // 信用卡：按负债展示。已用 = max(0, -balance),可用 = 额度 - 已用(对齐 mobile）。
  const isCreditCard = accountType === 'credit_card'
  const ccLimit = typeof row.credit_limit === 'number' ? row.credit_limit : null
  const ccAmounts = creditCardAmounts(displayBalance, ccLimit)
  const ccDisplay = ccAmounts.overpayment > 0 ? ccAmounts.overpayment : ccAmounts.debt
  const ccLabel = ccAmounts.overpayment > 0 ? 'accounts.credit.overpayment' : 'accounts.bankcard.currentOwed'
  const ccAvailable = ccAmounts.estimatedAvailable
  const hasBillingDay =
    isCreditCard &&
    typeof row.billing_day === 'number' &&
    Number.isInteger(row.billing_day) &&
    row.billing_day >= 1 &&
    row.billing_day <= 31
  const hasPaymentDueDay =
    isCreditCard &&
    typeof row.payment_due_day === 'number' &&
    Number.isInteger(row.payment_due_day) &&
    row.payment_due_day >= 1 &&
    row.payment_due_day <= 31

  return (
    <div
      className={`group relative overflow-hidden rounded-xl text-white shadow-md transition-all hover:-translate-y-0.5 hover:shadow-lg ${
        onClick ? 'cursor-pointer' : ''
      }`}
      style={{
        // 比 16:10 稍高一点，正文能放三列 stats 不挤。
        aspectRatio: '16 / 11',
        background: `linear-gradient(135deg, ${color} 0%, ${color}d9 40%, ${color}99 75%, ${color}66 100%)`,
        boxShadow: `0 4px 12px -4px ${color}66, 0 1px 2px rgba(0,0,0,0.06)`
      }}
      onClick={onClick}
    >
      {/* 装饰 1：右上大圆（mobile 同款） */}
      <div
        className="pointer-events-none absolute -right-8 -top-10 h-24 w-24 rounded-full bg-white/15"
        aria-hidden
      />
      {/* 装饰 2：左下小圆，对角呼应 */}
      <div
        className="pointer-events-none absolute -left-6 -bottom-10 h-20 w-20 rounded-full bg-white/10"
        aria-hidden
      />
      {/* 装饰 3：radial highlight */}
      <div
        className="pointer-events-none absolute inset-0 opacity-60"
        style={{
          background:
            'radial-gradient(circle at 30% 20%, rgba(255,255,255,0.22) 0%, transparent 55%)'
        }}
        aria-hidden
      />
      {/* 装饰 4：斜向细纹（激光蚀刻花纹） */}
      <svg
        className="pointer-events-none absolute inset-0 h-full w-full opacity-[0.12] mix-blend-overlay"
        viewBox="0 0 160 110"
        preserveAspectRatio="none"
        aria-hidden
      >
        <defs>
          <pattern
            id={`card-grid-${row.id}`}
            width="12"
            height="12"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(25)"
          >
            <path d="M0 0 L12 0" stroke="#fff" strokeWidth="0.5" opacity="0.6" />
          </pattern>
        </defs>
        <rect width="160" height="110" fill={`url(#card-grid-${row.id})`} />
      </svg>
      {/* 装饰 5：斜向磨砂反光条 */}
      <div
        className="pointer-events-none absolute -left-1/4 top-0 h-full w-1/2 opacity-30"
        style={{
          background:
            'linear-gradient(100deg, transparent 0%, rgba(255,255,255,0.25) 50%, transparent 100%)'
        }}
        aria-hidden
      />

      <div className="relative flex h-full flex-col p-2.5">
        {/* 顶部：类型图标 + 账户名 + 不计入 pill + 币种 pill */}
        <div className="flex items-center gap-1.5">
          <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-white/95 shadow-sm ring-1 ring-white/50">
            <TypeIcon type={accountType} size={16} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[12px] font-semibold leading-tight drop-shadow-sm">
              {row.name}
            </div>
            {typeof row.tx_count === 'number' ? (
              <div className="text-[9px] leading-tight text-white/75 tabular-nums">
                {row.tx_count} {t('home.topAccounts.countUnit')}
              </div>
            ) : null}
          </div>
          {!isCountedInTotal(row) ? (
            <span className="shrink-0 rounded bg-white/25 px-1 py-[1px] text-[9px] font-semibold">
              {t('accounts.excludeFromTotal.badge')}
            </span>
          ) : null}
          <span className="shrink-0 rounded bg-white/25 px-1 py-[1px] text-[9px] font-semibold tracking-wider">
            {currency}
          </span>
        </div>

        {/* 正文：按类型切换布局 */}
        {isLoan ? (
          <div className="mt-auto">
            <div className="text-[9px] uppercase tracking-[0.15em] text-white/75">
              {loanOverpayment
                ? t('accounts.loan.overpayment')
                : t('accounts.bankcard.currentOwed')}
            </div>
            <Amount
              value={loanDisplayValue}
              currency={currency}
              showCurrency
              bold
              className="mt-0.5 block text-[18px] leading-tight drop-shadow text-white"
            />
          </div>
        ) : isCreditCard ? (
          <div className="mt-auto flex flex-col gap-1.5">
            {!hasBillingDay ? (
              <div
                role="status"
                className="flex items-center justify-between gap-1.5 rounded-md border border-amber-200/90 bg-amber-300/95 px-2 py-1 text-[10px] font-medium text-amber-950 shadow-sm"
              >
                <span className="flex min-w-0 items-center gap-1 truncate font-semibold">
                  <AlertTriangle className="h-3 w-3 shrink-0" />
                  <span className="truncate">{t('accounts.credit.statement.cardMissingBillingDay')}</span>
                </span>
                {canManage ? (
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation()
                      onEdit()
                    }}
                    className="shrink-0 rounded bg-amber-950/90 px-1.5 py-0.5 text-[10px] font-semibold text-amber-50 transition-colors hover:bg-amber-950"
                  >
                    {t('accounts.credit.statement.goSetBillingDay')} ›
                  </button>
                ) : null}
              </div>
            ) : creditStatement ? (
              <div className="flex items-end justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1 text-[9px] uppercase tracking-[0.12em] text-white/80">
                    <span>{t('accounts.credit.statement.dueTitle')}</span>
                    <span className="text-white/60">
                      {formatCreditCycleRange(creditStatement.cycle)}
                    </span>
                  </div>
                  {creditStatement.isPaidOff ? (
                    <span className="mt-0.5 inline-block rounded bg-emerald-400/25 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-50 ring-1 ring-emerald-200/40">
                      {t('accounts.credit.statement.paidOff')}
                    </span>
                  ) : (
                    <Amount
                      value={creditStatement.statementDue}
                      currency={currency}
                      showCurrency
                      bold
                      className="mt-0.5 block text-[15px] leading-tight drop-shadow text-white"
                    />
                  )}
                </div>
                {creditStatement.cycle.daysUntilDue !== null ? (
                  <span
                    className={`shrink-0 rounded-full px-1.5 py-0.5 text-[9px] font-semibold tabular-nums ${
                      creditStatement.cycle.daysUntilDue <= 3 && !creditStatement.isPaidOff
                        ? 'bg-rose-500/80 text-white ring-1 ring-white/40'
                        : 'bg-white/20 text-white/95'
                    }`}
                  >
                    {creditStatement.cycle.daysUntilDue === 0
                      ? t('accounts.credit.statement.dueToday')
                      : t('accounts.credit.statement.daysLeft', {
                          days: creditStatement.cycle.daysUntilDue
                        })}
                  </span>
                ) : !hasPaymentDueDay ? (
                  <button
                    type="button"
                    disabled={!canManage}
                    onClick={(event) => {
                      event.stopPropagation()
                      onEdit()
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-200/90 bg-amber-300/95 px-1.5 py-0.5 text-[9px] font-semibold text-amber-950 shadow-sm transition-colors hover:bg-amber-200 disabled:opacity-60"
                  >
                    <AlertTriangle className="h-2.5 w-2.5 shrink-0" />
                    <span>{t('accounts.credit.statement.cardMissingPaymentDueDay')}</span>
                  </button>
                ) : null}
              </div>
            ) : !hasPaymentDueDay ? (
              <div
                role="status"
                className="flex items-center justify-between gap-1.5 rounded-md border border-amber-200/90 bg-amber-300/95 px-2 py-1 text-[10px] font-medium text-amber-950 shadow-sm"
              >
                <span className="flex min-w-0 items-center gap-1 truncate font-semibold">
                  <AlertTriangle className="h-3 w-3 shrink-0" />
                  <span className="truncate">{t('accounts.credit.statement.cardMissingPaymentDueDay')}</span>
                </span>
                {canManage ? (
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation()
                      onEdit()
                    }}
                    className="shrink-0 rounded bg-amber-950/90 px-1.5 py-0.5 text-[10px] font-semibold text-amber-50 transition-colors hover:bg-amber-950"
                  >
                    {t('accounts.credit.statement.goSetPaymentDueDay')} ›
                  </button>
                ) : null}
              </div>
            ) : null}
            {ccLimit !== null ? (
              <div className="grid grid-cols-3 gap-1 rounded-md bg-black/15 px-2 py-1.5 backdrop-blur-[1px]">
                <StatCell
                  label={t('accounts.field.creditLimit')}
                  value={ccLimit}
                  currency={currency}
                />
                <StatCell
                  label={t(ccLabel)}
                  value={ccDisplay}
                  currency={currency}
                />
                <StatCell
                  label={t('accounts.bankcard.creditAvailable')}
                  value={ccAvailable as number}
                  currency={currency}
                />
              </div>
            ) : !creditStatement ? (
              <div>
                <div className="text-[9px] uppercase tracking-[0.15em] text-white/75">
                  {t(ccLabel)}
                </div>
                <Amount
                  value={ccDisplay}
                  currency={currency}
                  showCurrency
                  bold
                  className="mt-0.5 block text-[18px] leading-tight drop-shadow text-white"
                />
              </div>
            ) : (
              <div className="flex items-center justify-between rounded-md bg-black/15 px-2 py-1 text-[10px] text-white/85 backdrop-blur-[1px]">
                <span className="text-white/70">{t(ccLabel)}</span>
                <Amount
                  value={ccDisplay}
                  currency={currency}
                  showCurrency={false}
                  bold
                  size="xs"
                  className="text-white"
                />
              </div>
            )}
          </div>
        ) : hasStats ? (
          <div className="mt-auto grid grid-cols-3 gap-1 rounded-md bg-black/15 px-2 py-1.5 backdrop-blur-[1px]">
            <StatCell
              label={t('accounts.bankcard.balance')}
              value={displayBalance}
              currency={currency}
              tone={displayBalance < 0 ? 'warn' : 'default'}
            />
            <StatCell
              label={t('accounts.bankcard.income')}
              value={row.income_total ?? 0}
              currency={currency}
            />
            <StatCell
              label={t('accounts.bankcard.expense')}
              value={row.expense_total ?? 0}
              currency={currency}
            />
          </div>
        ) : (
          <div className="mt-auto">
            <div className="text-[9px] uppercase tracking-[0.15em] text-white/75">
              {isLiability ? t('accounts.bankcard.owedLabel') : t('accounts.bankcard.balanceLabel')}
            </div>
            <Amount
              value={displayBalance}
              currency={currency}
              showCurrency
              bold
              className="mt-0.5 block text-[16px] leading-tight drop-shadow text-white"
            />
          </div>
        )}
      </div>

      {/* hover 操作按钮浮层（右上角，避开正文 stats） */}
      <div className="absolute right-1.5 top-9 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
        {onAdjustBalance ? (
          <button
            type="button"
            disabled={!canManage}
            onClick={(event) => {
              event.stopPropagation()
              onAdjustBalance()
            }}
            className="rounded bg-black/35 px-1.5 py-0.5 text-[10px] text-white backdrop-blur hover:bg-primary/80"
          >
            {t('accounts.button.adjustBalance')}
          </button>
        ) : null}
        <button
          type="button"
          disabled={!canManage}
          onClick={(event) => {
            event.stopPropagation()
            onEdit()
          }}
          className="rounded bg-black/35 px-1.5 py-0.5 text-[10px] text-white backdrop-blur hover:bg-primary/80"
        >
          {t('common.edit')}
        </button>
        {onDelete ? (
          <button
            type="button"
            disabled={!canManage}
            onClick={(event) => {
              event.stopPropagation()
              onDelete()
            }}
            className="rounded bg-black/35 px-1.5 py-0.5 text-[10px] text-white backdrop-blur hover:bg-destructive/60"
          >
            {t('common.delete')}
          </button>
        ) : null}
      </div>
    </div>
  )
}

function StatCell({
  label,
  value,
  currency,
  tone = 'default'
}: {
  label: string
  value: number
  currency: string
  tone?: 'default' | 'warn'
}) {
  return (
    <div className="flex min-w-0 flex-col items-start gap-[1px]">
      <span className="text-[9px] uppercase tracking-wider text-white/70">{label}</span>
      <Amount
        value={value}
        currency={currency}
        showCurrency={false}
        bold
        size="xs"
        className={`leading-tight drop-shadow-sm ${
          tone === 'warn' ? 'text-amber-100' : 'text-white'
        }`}
      />
    </div>
  )
}

// 与 mobile 端 account_type_utils.dart 对齐的 4 大账户分组 × 14 种账户类型。
// label 由 accountTypeLabel() 走 i18n 查 accountType.<value>,这里只保留 value
// 顺序——顺序决定了分组/下拉里的展示顺序。
export const ACCOUNT_TYPE_GROUPS = [
  {
    id: 'daily',
    labelKey: 'accounts.group.daily',
    types: ['cash', 'bank_card', 'alipay', 'wechat', 'other'],
  },
  {
    id: 'liability',
    labelKey: 'accounts.group.liability',
    types: ['credit_card', 'loan'],
  },
  {
    id: 'investment',
    labelKey: 'accounts.group.investment',
    types: ['investment', 'deposit', 'social_fund', 'insurance'],
  },
  {
    id: 'fixed_receivable',
    labelKey: 'accounts.group.fixedReceivable',
    types: ['real_estate', 'vehicle', 'receivable'],
  },
] as const

/** 非日常账户集合：余额校准/更新市值默认勾选不计入收支与不计入预算。 */
export const DEFAULT_EXCLUDE_ADJUSTMENT_TYPES = new Set([
  'investment',
  'deposit',
  'social_fund',
  'insurance',
  'real_estate',
  'vehicle',
  'receivable',
  'loan',
])

// 账户类型 → 品牌 SVG 图标路径。SVG 已从 BeeCount (mobile) `assets/icons/*.svg`
// 拷到 `web/public/icons/account/`，公共资源目录直接通过 URL 访问即可（不用
// 打包到 bundle）。`other` 回退到 `other_account.svg`，其它直接同名。
export const ACCOUNT_TYPE_ICON_URL: Record<string, string> = {
  cash: '/icons/account/cash.svg',
  bank_card: '/icons/account/bank_card.svg',
  alipay: '/icons/account/alipay.svg',
  wechat: '/icons/account/wechat.svg',
  other: '/icons/account/other_account.svg',
  credit_card: '/icons/account/credit_card.svg',
  loan: '/icons/account/loan.svg',
  investment: '/icons/account/investment.svg',
  deposit: '/icons/account/deposit.svg',
  social_fund: '/icons/account/social_fund.svg',
  insurance: '/icons/account/insurance.svg',
  real_estate: '/icons/account/real_estate.svg',
  vehicle: '/icons/account/vehicle.svg',
  receivable: '/icons/account/receivable.svg',
}

function TypeIcon({ type, size = 28 }: { type: string; size?: number }) {
  const src = ACCOUNT_TYPE_ICON_URL[type] || ACCOUNT_TYPE_ICON_URL.other
  return (
    <img
      src={src}
      alt=""
      width={size}
      height={size}
      className="block select-none"
      draggable={false}
    />
  )
}

// 每种账户类型对应的品牌色，用于卡片边框/渐变。与 AssetCompositionDonut
// 的配色保持一致，这样 overview 的饼图和这里的分组颜色呼应。
export const ACCOUNT_TYPE_COLORS: Record<string, string> = {
  cash: '#10b981',
  bank_card: '#3b82f6',
  alipay: '#06b6d4',
  wechat: '#22c55e',
  other: '#64748b',
  credit_card: '#ef4444',
  loan: '#dc2626',
  investment: '#ec4899',
  deposit: '#0EA5E9',
  social_fund: '#84cc16',
  insurance: '#14b8a6',
  real_estate: '#8b5cf6',
  vehicle: '#f59e0b',
  receivable: '#009688',
}

/** 账户类型 label i18n 查找:先看 accountType.<value> key,回退到原始 value。
 *  参数 tt 是 useT() 返回的查找函数。 */
function accountTypeLabel(tt: (k: string) => string, value?: string | null): string {
  if (!value) return '-'
  const key = `accountType.${value}`
  const translated = tt(key)
  // useT 没命中的 key 会把 key 原样返回,说明当前 locale 没定义
  if (translated === key) return value
  return translated
}

// ── 多币种聚合 ────────────────────────────────────────────────────────────
// 铁律:资产统计绝不跨币种相加($1000 不是 ¥1000)。所有汇总先按币种切分再各算各
// 的:单币种(绝大多数)维持单一 hero + 饼图;多币种则每币种一张卡 + 各自饼图。
// 没有汇率基建、也不做换算 —— 宁可不给单一总额,也不给一个错的合并数字。

/** 一种币种的聚合结果:净值汇总 + 该币种内按类型分组(组里带饼图所需 subtotal)。 */
export type CurrencyBucket = {
  currency: string
  summary: AssetSummary
  groups: AssetGroup[]
}

// 类型展示顺序:按 4 大分组顺序展开(日常资金 → 信用与负债 → 投资与储蓄 → 固定与应收)。
export const ACCOUNT_ORDER: string[] = ACCOUNT_TYPE_GROUPS.flatMap((g) => [...g.types])

/** 按账户类型分组。每组小计再按币种拆:同一类型若混多币种(只会出现在底部跨币种
 *  列表),各币种独立累计、不相加。单币种入参时每组只有 1 条 subtotal。 */
export function computeTypeGroups(rows: ReadAccount[], t: (k: string) => string): AssetGroup[] {
  const buckets: Record<string, ReadAccount[]> = {}
  for (const row of rows) {
    const key = ACCOUNT_ORDER.includes(row.account_type || '') ? row.account_type! : 'other'
    buckets[key] = buckets[key] || []
    buckets[key].push(row)
  }
  return ACCOUNT_ORDER.filter((type) => (buckets[type] || []).length > 0).map((type) => {
    const groupRows = (buckets[type] || []).slice().sort((a, b) => a.name.localeCompare(b.name))
    const countedRows = groupRows.filter(isCountedInTotal)
    const isLiability = LIABILITY_TYPES.has(type)
    // 负债类(信用卡 / 贷款)“共欠”只汇总欠款(<=0);另一账户的溢缴(>0)属于正资产,不抵销这里的欠款。
    // 不计入总资产(exclude_from_total)的账户保留在 rows 列表中,但不计入组小计与资产构成。
    const byCur = new Map<string, number>()
    for (const r of groupRows) {
      const cur = (r.currency || 'CNY').toUpperCase()
      if (!byCur.has(cur)) byCur.set(cur, 0)
      if (!isCountedInTotal(r)) continue
      const balance = accountBalance(r)
      byCur.set(cur, (byCur.get(cur) ?? 0) + (isLiability ? Math.min(balance, 0) : balance))
    }
    return {
      type,
      label: accountTypeLabel(t, type),
      color: ACCOUNT_TYPE_COLORS[type] || '#94a3b8',
      isLiability,
      rows: groupRows,
      positiveAssetTotal:
        byCur.size > 1
          ? undefined
          : countedRows.reduce((sum, r) => sum + Math.max(accountBalance(r), 0), 0),
      negativeAssetTotal:
        byCur.size > 1
          ? undefined
          : isLiability
            ? 0
            : countedRows.reduce((sum, r) => sum + Math.min(accountBalance(r), 0), 0),
      subtotals: [...byCur.entries()].map(([currency, value]) => ({ currency, value }))
    }
  })
}

/**
 * 多币种时:每种币种一张卡 —— 顶部币种 badge + 净值,中间资产/负债,底部该币种
 * 自己的构成饼图。金额全部带该币种符号,绝不跟其它币种混。
 */
export function CurrencyAssetCard({ entry }: { entry: CurrencyBucket }) {
  const t = useT()
  const { currency, summary, groups } = entry
  return (
    <div className="flex flex-col overflow-hidden rounded-2xl border border-border/50 bg-card/60">
      <div className="flex items-center justify-between gap-2 border-b border-border/40 px-4 py-3">
        <span className="rounded-md bg-primary/10 px-2 py-0.5 text-xs font-semibold tracking-wide text-primary">
          {currency}
        </span>
        <div className="min-w-0 text-right">
          <div className="text-[9px] uppercase tracking-[0.2em] text-muted-foreground">
            {t('accounts.netWorth')}
          </div>
          <Amount
            value={summary.netWorth}
            currency={currency}
            showCurrency
            size="2xl"
            bold
            tone={summary.netWorth >= 0 ? 'positive' : 'negative'}
            className="block"
          />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2 px-4 py-3">
        <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/5 px-2.5 py-1.5">
          <div className="text-[9px] uppercase tracking-wider text-emerald-600/80 dark:text-emerald-400/80">
            {t('accounts.assets')}
          </div>
          <Amount
            value={summary.assetTotal}
            currency={currency}
            showCurrency
            size="md"
            bold
            tone="positive"
            className="mt-0.5 block"
          />
        </div>
        <div className="rounded-lg border border-rose-500/25 bg-rose-500/5 px-2.5 py-1.5">
          <div className="text-[9px] uppercase tracking-wider text-rose-600/80 dark:text-rose-400/80">
            {t('accounts.liabilities')}
          </div>
          <Amount
            value={Math.abs(summary.liabilityTotal)}
            currency={currency}
            showCurrency
            size="md"
            bold
            tone="negative"
            className="mt-0.5 block"
          />
        </div>
      </div>
      <AssetsCompositionMini
        groups={groups}
        currency={currency}
        showCurrency
        embedded
      />
    </div>
  )
}

type AccountsPanelProps = {
  form: AccountForm
  rows: ReadAccount[]
  canManage: boolean
  showCreatorColumn?: boolean
  onFormChange: (next: AccountForm) => void
  onSave: () => Promise<boolean> | boolean
  onReset: () => void
  onEdit: (row: ReadAccount) => void
  onDelete?: (row: ReadAccount) => void
  onAdjustBalance?: (row: ReadAccount) => void
  onClickAccount?: (row: ReadAccount) => void
  /** true 时跳过多币种「每币种一张卡」网格区(用于折算汇总视图);缺省 false,
   *  其它调用方零影响。详见 MobileStyleAssets。 */
  hideCurrencyCards?: boolean
  /** 账户隐藏(issue #240):底部「已隐藏」分区每张卡的快捷「恢复」按钮回调。
   *  不传则该按钮不渲染(调用方尚未接线时零影响)。 */
  onRestore?: (row: ReadAccount) => void
  /** 信用卡本期账单派生摘要表(按 account.id 索引)。 */
  creditStatements?: Record<string, CreditCardStatement>
  /** 外部命令式打开编辑弹窗（如详情弹窗点「去设置账单日 / 去设置还款日」）。 */
  externalEditTrigger?: { seq: number; focusField?: 'billing_day' | 'payment_due_day' } | null
}

export function AccountsPanel({
  form,
  rows,
  canManage,
  showCreatorColumn = false,
  onFormChange,
  onSave,
  onReset,
  onEdit,
  onDelete,
  onAdjustBalance,
  onClickAccount,
  hideCurrencyCards = false,
  onRestore,
  creditStatements,
  externalEditTrigger = null
}: AccountsPanelProps) {
  const t = useT()
  const [open, setOpen] = useState(false)
  // #450 同款:保存请求返回前的连点会重复创建 —— 单飞守卫 + 按钮禁用。
  const { saving, guard } = useSingleFlight()

  useEffect(() => {
    if (!externalEditTrigger || externalEditTrigger.seq <= 0) return
    setOpen(true)
    const targetField = externalEditTrigger.focusField
    if (!targetField) return
    const timer = window.setTimeout(() => {
      const targetId =
        targetField === 'payment_due_day'
          ? 'account-payment-due-day-input'
          : 'account-billing-day-input'
      const el = document.getElementById(targetId)
      if (el instanceof HTMLInputElement) {
        el.focus()
        el.scrollIntoView({ behavior: 'smooth', block: 'center' })
      }
    }, 80)
    return () => window.clearTimeout(timer)
  }, [externalEditTrigger])

  // 账户隐藏(issue #240):净资产 hero / 资产构成饼图按 D1 用全量 rows 计算
  // (隐藏不改「钱在哪」);只有「底部分组列表」拆成在用/已隐藏两部分展示。
  const visibleRows = useMemo(() => rows.filter((row) => !row.hidden), [rows])
  const hiddenRows = useMemo(() => rows.filter((row) => row.hidden), [rows])

  // 按币种切分后再聚合 —— 资产统计绝不跨币种相加(见 computeCurrencySummary)。
  // 单币种(绝大多数场景)→ currencyBuckets 只有 1 条,顶部展示完全维持原样。
  // 用全量 rows(含隐藏)算,对齐 D1:隐藏账户仍计入净资产/资产构成。
  const currencyBuckets = useMemo<CurrencyBucket[]>(() => {
    return [...splitByCurrency(rows).entries()]
      .map(([currency, curRows]) => ({
        currency,
        summary: computeCurrencySummary(curRows),
        groups: computeTypeGroups(curRows.filter(isCountedInTotal), t)
      }))
      // 体量大的币种排前面(资产 + |负债|)
      .sort(
        (a, b) =>
          b.summary.assetTotal +
          Math.abs(b.summary.liabilityTotal) -
          (a.summary.assetTotal + Math.abs(a.summary.liabilityTotal))
      )
  }, [rows, t])

  // 底部列表:跨币种按类型分组(每组小计按币种拆,见 computeTypeGroups)。
  // 只用在用账户 —— 隐藏账户退场到底部「已隐藏」分区(HiddenAccountsSection)。
  const listGroups = useMemo(() => computeTypeGroups(visibleRows, t), [visibleRows, t])

  // 顶部"新建账户"按钮 —— rows 空时也要显示,否则首次使用没法建账户。
  // 复用现有 dialog,form 重置成 defaults 让 dialog 进入 create 模式。
  const handleOpenCreate = () => {
    onFormChange(accountDefaults())
    setOpen(true)
  }

  return (
    <>
      {/* 卡片式布局不再套 ListTableShell 的灰色 header；hero 已经自带标题级
          视觉锚，再加一个"资产管理"横条显得冗余。
          有数据时:button 在 stats 卡片下方(MobileStyleAssets 内部);
          空数据时:把 button 显示在 EmptyState 上方,引导首次创建。 */}
      {rows.length === 0 ? (
        <>
          <div className="mb-3 flex items-center justify-end">
            <Button size="sm" disabled={!canManage} onClick={handleOpenCreate}>
              {t('accounts.button.create')}
            </Button>
          </div>
          <EmptyState
            icon={
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none"
                   stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"
                   strokeLinejoin="round">
                <rect x="2" y="5" width="20" height="14" rx="2" />
                <path d="M2 10h20" />
                <path d="M6 15h4" />
              </svg>
            }
            title={t('accounts.empty.title')}
            description={t('accounts.empty.desc')}
          />
        </>
      ) : (
        <MobileStyleAssets
          byCurrency={currencyBuckets}
          listGroups={listGroups}
          hiddenRows={hiddenRows}
          canManage={canManage}
          onEdit={(row) => {
            onEdit(row)
            setOpen(true)
          }}
          onDelete={onDelete}
          onAdjustBalance={onAdjustBalance}
          onClickAccount={onClickAccount}
          onCreate={handleOpenCreate}
          hideCurrencyCards={hideCurrencyCards}
          onRestore={onRestore}
          creditStatements={creditStatements}
        />
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[88vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{form.editingId ? t('accounts.button.update') : t('accounts.button.create')}</DialogTitle>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="space-y-1">
              <Label>{t('accounts.table.name')}</Label>
              <Input
                placeholder={t('accounts.placeholder.name')}
                value={form.name}
                onChange={(e) => onFormChange({ ...form, name: e.target.value })}
              />
            </div>
            <div className="grid gap-3 md:grid-cols-2">
              <div className="space-y-1">
                <Label>{t('accounts.table.type')}</Label>
                {/* 编辑模式下:12 种资产类型之间可自由切换;禁止资产 ↔ 负债跨方向互改,
                    防止正负余额语义翻转。新建时无限制。 */}
                <Select
                  value={form.account_type || 'cash'}
                  onValueChange={(value) => {
                    if (form.editingId) {
                      const wasLiability = LIABILITY_TYPES.has(form.account_type || '')
                      const willBeLiability = LIABILITY_TYPES.has(value)
                      if (wasLiability !== willBeLiability) return
                    }
                    const next: AccountForm = { ...form, account_type: value }
                    if (!form.editingId && value === 'loan' && form.account_type !== 'loan') {
                      next.credit_balance_state = 'debt'
                    }
                    // 离开 credit_card → 清空信用卡专属字段
                    if (form.account_type === 'credit_card' && value !== 'credit_card') {
                      next.credit_limit = ''
                      next.billing_day = ''
                      next.payment_due_day = ''
                      next.billing_day_rule = 'next_cycle'
                    }
                    // 离开 bank_card / credit_card → 清空银行卡元信息
                    const wasBankOrCredit = form.account_type === 'bank_card' || form.account_type === 'credit_card'
                    const isBankOrCredit = value === 'bank_card' || value === 'credit_card'
                    if (wasBankOrCredit && !isBankOrCredit) {
                      next.bank_name = ''
                      next.card_last_four = ''
                    }
                    onFormChange(next)
                  }}
                >
                  <SelectTrigger>
                    <SelectValue placeholder={t('accounts.placeholder.type')} />
                  </SelectTrigger>
                  <SelectContent className="max-h-80">
                    {ACCOUNT_TYPE_GROUPS.map((group, idx) => {
                      const editingIsLiability = LIABILITY_TYPES.has(form.account_type || '')
                      return (
                        <div key={group.id}>
                          <div
                            className={`${
                              idx > 0 ? 'mt-1 border-t border-border/50 ' : ''
                            }px-2 py-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground`}
                          >
                            {t(group.labelKey)}
                          </div>
                          {group.types.map((ty) => {
                            const crossDirection =
                              Boolean(form.editingId) &&
                              LIABILITY_TYPES.has(ty) !== editingIsLiability
                            return (
                              <SelectItem key={ty} value={ty} disabled={crossDirection}>
                                {accountTypeLabel(t, ty)}
                              </SelectItem>
                            )
                          })}
                        </div>
                      )
                    })}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>{t('accounts.table.currency')}</Label>
                {/* 复用 CurrencySelectorTrigger:点开后弹搜索 + 区域分组 dialog。
                    页面层(AccountsPage)负责"已有交易则锁定币种"的判断,这里
                    只是个普通选择器。 */}
                <CurrencySelectorTrigger
                  value={form.currency || 'CNY'}
                  onChange={(code) => onFormChange({ ...form, currency: code })}
                />
              </div>
            </div>
            {(() => {
              const isLiability = LIABILITY_TYPES.has(form.account_type || '')
              const overpaymentKey =
                form.account_type === 'loan'
                  ? 'accounts.loan.overpayment'
                  : 'accounts.credit.overpayment'
              const balanceLabel = isLiability
                ? t(
                    form.credit_balance_state === 'overpayment'
                      ? overpaymentKey
                      : 'accounts.bankcard.currentOwed'
                  )
                : t(form.editingId ? 'detail.stats.currentBalance' : 'accounts.table.init')
              const balancePlaceholder = isLiability
                ? t(
                    form.credit_balance_state === 'overpayment'
                      ? overpaymentKey
                      : 'accounts.bankcard.currentOwed'
                  )
                : t('accounts.placeholder.initialBalance')
              return (
                <div className="space-y-1">
                  <Label>{balanceLabel}</Label>
                  {isLiability && !form.editingId ? (
                    <Select
                      value={form.credit_balance_state}
                      onValueChange={(value) =>
                        onFormChange({
                          ...form,
                          credit_balance_state: value as 'debt' | 'overpayment'
                        })
                      }
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="debt">{t('accounts.bankcard.currentOwed')}</SelectItem>
                        <SelectItem value="overpayment">{t(overpaymentKey)}</SelectItem>
                      </SelectContent>
                    </Select>
                  ) : null}
                  <Input
                    aria-label={balanceLabel}
                    placeholder={balancePlaceholder}
                    value={form.initial_balance}
                    readOnly={Boolean(form.editingId)}
                    onChange={(e) => onFormChange({ ...form, initial_balance: e.target.value })}
                  />
                </div>
              )
            })()}

            {form.editingId ? <p className="text-xs text-muted-foreground">{t('accounts.credit.editBalanceHint')}</p> : null}
            {form.account_type === 'credit_card' ? <p className="text-xs text-muted-foreground">{t('accounts.credit.estimateHint')}</p> : null}
            {/* 信用卡专属:信用额度 + 账单日 + 还款日(对齐 mobile credit_card
                section)。还款提醒是 mobile 本地 SharedPreferences 不走 server,
                web 暂不支持。 */}
            {form.account_type === 'credit_card' ? (
              <div className="rounded-md border border-border/50 bg-muted/20 p-3 space-y-3">
                <div className="text-xs font-semibold text-muted-foreground">
                  {t('accounts.section.creditCard')}
                </div>
                <div className="grid gap-3 md:grid-cols-3">
                  <div className="space-y-1">
                    <Label>{t('accounts.field.creditLimit')}</Label>
                    <Input
                      type="number"
                      inputMode="decimal"
                      placeholder="0"
                      value={form.credit_limit}
                      onChange={(e) => onFormChange({ ...form, credit_limit: e.target.value })}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="account-billing-day-input">{t('accounts.field.billingDay')}</Label>
                    <Input
                      id="account-billing-day-input"
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={31}
                      placeholder="1-31"
                      value={form.billing_day}
                      onChange={(e) => onFormChange({ ...form, billing_day: e.target.value })}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="account-payment-due-day-input">{t('accounts.field.paymentDueDay')}</Label>
                    <Input
                      id="account-payment-due-day-input"
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={31}
                      placeholder="1-31"
                      value={form.payment_due_day}
                      onChange={(e) => onFormChange({ ...form, payment_due_day: e.target.value })}
                    />
                  </div>
                </div>
                {/* 账单日当天消费归属(与 App PR #701 同步):未设账单日时禁用 */}
                {(() => {
                  const billingDayNum = form.billing_day.trim() ? Number(form.billing_day) : null
                  const hasValidBillingDay =
                    billingDayNum !== null &&
                    Number.isInteger(billingDayNum) &&
                    billingDayNum >= 1 &&
                    billingDayNum <= 31
                  return (
                    <div className="space-y-1.5 border-t border-border/40 pt-2.5">
                      <Label>{t('accounts.credit.billingDayRule.title')}</Label>
                      <div className="grid grid-cols-2 gap-1.5">
                        {(['next_cycle', 'current_cycle'] as const).map((option) => {
                          const active = form.billing_day_rule === option
                          return (
                            <button
                              key={option}
                              type="button"
                              disabled={!hasValidBillingDay}
                              onClick={() => onFormChange({ ...form, billing_day_rule: option })}
                              className={`rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                                active
                                  ? 'border-primary bg-primary/10 text-primary'
                                  : 'border-border/60 bg-background/60 text-muted-foreground hover:text-foreground'
                              }`}
                            >
                              {option === 'next_cycle'
                                ? t('accounts.credit.billingDayRule.nextCycle')
                                : t('accounts.credit.billingDayRule.currentCycle')}
                            </button>
                          )
                        })}
                      </div>
                      <p className="text-[11px] leading-relaxed text-muted-foreground">
                        {!hasValidBillingDay
                          ? t('accounts.credit.billingDayRule.needDay')
                          : form.billing_day_rule === 'current_cycle'
                            ? t('accounts.credit.billingDayRule.currentCycleDesc', {
                                day: billingDayNum
                              })
                            : t('accounts.credit.billingDayRule.nextCycleDesc', {
                                day: billingDayNum
                              })}
                      </p>
                    </div>
                  )
                })()}
              </div>
            ) : null}

            {/* 银行卡 / 信用卡 元信息:开户行 + 卡号后四位。 */}
            {form.account_type === 'bank_card' || form.account_type === 'credit_card' ? (
              <div className="grid gap-3 md:grid-cols-2">
                <div className="space-y-1">
                  <Label>{t('accounts.field.bankName')}</Label>
                  <Input
                    placeholder={t('accounts.field.bankNameHint')}
                    value={form.bank_name}
                    onChange={(e) => onFormChange({ ...form, bank_name: e.target.value })}
                  />
                </div>
                <div className="space-y-1">
                  <Label>{t('accounts.field.cardLastFour')}</Label>
                  <Input
                    inputMode="numeric"
                    maxLength={4}
                    placeholder="****"
                    value={form.card_last_four}
                    onChange={(e) => {
                      // 只接受数字,最多 4 位 — 跟 mobile 一致(maxLength: 4)
                      const next = e.target.value.replace(/\D/g, '').slice(0, 4)
                      onFormChange({ ...form, card_last_four: next })
                    }}
                  />
                </div>
              </div>
            ) : null}

            {/* 备注 — 所有类型可填。 */}
            <div className="space-y-1">
              <Label>{t('accounts.field.note')}</Label>
              <textarea
                className="flex min-h-[60px] w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                placeholder={t('accounts.field.noteHint')}
                rows={3}
                value={form.note}
                onChange={(e) => onFormChange({ ...form, note: e.target.value })}
              />
            </div>

            {/* 不计入总资产(BeeCount #651):新建/编辑均可设置。 */}
            <div className="flex items-center justify-between rounded-lg border border-border/60 bg-muted/20 px-3 py-2">
              <div className="min-w-0 pr-3">
                <p className="text-sm font-medium">{t('accounts.excludeFromTotal.toggleLabel')}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {t('accounts.excludeFromTotal.toggleHint')}
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={form.exclude_from_total}
                aria-label={t('accounts.excludeFromTotal.toggleLabel') as string}
                onClick={() =>
                  onFormChange({ ...form, exclude_from_total: !form.exclude_from_total })
                }
                className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
                  form.exclude_from_total ? 'bg-primary' : 'bg-muted-foreground/30'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                    form.exclude_from_total ? 'translate-x-[18px]' : 'translate-x-0.5'
                  }`}
                />
              </button>
            </div>

            {/* 账户隐藏(issue #240):只在编辑已有账户时提供切换 —— 新建账户
                隐藏没有产品意义(对齐 mobile:入口在账户编辑页)。切换保存后经
                写端点反向生成同步变更,App 端正常 pull 收敛。 */}
            {form.editingId ? (
              <div className="flex items-center justify-between rounded-lg border border-border/60 bg-muted/20 px-3 py-2">
                <div className="min-w-0 pr-3">
                  <p className="text-sm font-medium">{t('accounts.hidden.toggleLabel')}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {t('accounts.hidden.toggleHint')}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={form.hidden}
                  aria-label={t('accounts.hidden.toggleLabel') as string}
                  onClick={() => onFormChange({ ...form, hidden: !form.hidden })}
                  className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
                    form.hidden ? 'bg-primary' : 'bg-muted-foreground/30'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                      form.hidden ? 'translate-x-[18px]' : 'translate-x-0.5'
                    }`}
                  />
                </button>
              </div>
            ) : null}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                onReset()
                setOpen(false)
              }}
            >
              {t('dialog.cancel')}
            </Button>
            <Button
              disabled={!canManage || saving}
              onClick={() =>
                guard(async () => {
                  const success = await onSave()
                  if (success) {
                    setOpen(false)
                  }
                })
              }
            >
              {form.editingId ? t('accounts.button.update') : t('accounts.button.create')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
