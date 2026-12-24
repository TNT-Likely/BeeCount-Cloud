import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import {
  createAccount,
  createCategory,
  createTransaction,
  deleteAccount,
  fetchExchangeRateOverrides,
  fetchExchangeRates,
  fetchNetWorthHistory,
  fetchWorkspaceAccounts,
  fetchWorkspaceCategories,
  fetchWorkspaceTags,
  fetchWorkspaceTransactions,
  updateAccount,
  type ExchangeRateOverride,
  type ExchangeRatesResponse,
  type NetWorthHistory,
  type ReadAccount,
  type ReadLedger,
  type WorkspaceAccount,
  type WorkspaceTag,
  type WorkspaceTransaction,
} from '@beecount/api-client'
import {
  Button,
  Card,
  CardContent,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  useT,
  useToast,
} from '@beecount/ui'
import {
  AccountsPanel,
  Amount,
  AssetsCompositionMini,
  ConfirmDialog,
  CurrencyAssetCard,
  DEFAULT_EXCLUDE_ADJUSTMENT_TYPES,
  LIABILITY_TYPES,
  accountDefaults,
  computeCurrencySummary,
  computeTypeGroups,
  effectiveRateToBase,
  formatAmountInput,
  isCountedInTotal,
  mergeGroupsToBase,
  normalizeBillingDayRule,
  resolveCurrencyFields,
  splitByCurrency,
  type AccountForm,
  type AssetGroup,
  type CreditCardStatement,
  type CurrencyBucket,
} from '@beecount/web-features'

import { NetWorthTrend } from '../../components/dashboard/NetWorthTrend'
import { ASSET_VIEW_KEY, type AssetView } from '../../lib/assetViewPrefs'
import { loadCreditCardStatementsBatch } from '../../lib/creditStatementLoader'
import { routePath } from '../../state/router'
import {
  dispatchOpenDetailAccount,
  onOpenEditAccount,
  type AccountEditFocusField,
} from '../../lib/txDialogEvents'
import { useAuth } from '../../context/AuthContext'
import { useLedgers } from '../../context/LedgersContext'
import { usePageCache } from '../../context/PageDataCacheContext'
import { useSyncRefresh } from '../../context/SyncSocketContext'
import { localizeError } from '../../i18n/errors'
import { useLedgerWrite } from '../../app/useLedgerWrite'

const ACCOUNT_DETAIL_PAGE_SIZE = 20
const BALANCE_SETTLEMENT_CATEGORY_NAME = '平账'
const BALANCE_SETTLEMENT_CATEGORY_ICON = 'balance'

type BalanceAdjustmentDraft = {
  row: WorkspaceAccount
  target: string
  current: number
  difference: number | null
  step: 'input' | 'choice'
  overpayment: boolean
  excludeFromStats: boolean
  excludeFromBudget: boolean
  targetLedgerId: string
}

/**
 * 解析账户页写操作使用的自有账本：
 * - 优先使用当前激活账本，但仅当当前用户是 Owner 且该账本为个人（非共享）账本；
 * - 否则优先挑选任一非共享的自有账本（避免对加入的共享账本发起写操作 403，
 *   也避免把个人「平账」流水泄露进共享家庭账本）；
 * - 若用户仅拥有共享账本，则退回第一个 role === 'owner' 的账本；
 * - 若用户没有任何自有账本，返回 null（由界面禁用写入口并提示错误）。
 */
export function resolveOwnerWriteLedger(
  ledgers: ReadonlyArray<ReadLedger>,
  activeLedgerId?: string | null,
): ReadLedger | null {
  const currentLedger = activeLedgerId
    ? ledgers.find((l) => l.ledger_id === activeLedgerId) ?? null
    : null
  if (currentLedger && currentLedger.role === 'owner' && !currentLedger.is_shared) {
    return currentLedger
  }
  return (
    ledgers.find((l) => l.role === 'owner' && !l.is_shared) ??
    ledgers.find((l) => l.role === 'owner') ??
    null
  )
}

/** 仅统计计入总资产账户涉及的币种集合（缺省归一为 CNY，与 splitByCurrency 口径一致）。 */
export function distinctCountedCurrencies(rows: ReadonlyArray<ReadAccount>): Set<string> {
  const distinct = new Set<string>()
  for (const account of rows) {
    if (!isCountedInTotal(account)) continue
    const cur = (account.currency || 'CNY').trim().toUpperCase()
    if (cur) distinct.add(cur)
  }
  return distinct
}

export type ConvertedAssetSummary =
  | null
  | { needsBase: true }
  | {
      needsBase: false
      base: string
      singleCurrency: boolean
      netWorth: number
      assetTotal: number
      liabilityTotal: number
      mergedGroups: AssetGroup[]
      buckets: CurrencyBucket[]
      missing: string[]
      rateDate: string | undefined
    }

/**
 * 资产页统一折算汇总纯计算：
 * - 先过滤 `isCountedInTotal`，避免被标记「不计入总资产」的外币账户触发伪多币种 / 缺失汇率告警；
 * - 若所有账户都标记为不计入总资产（`rows.length > 0 && countedRows.length === 0`），
 *   返回干净的 0.00 单币种汇总（保持 KPI 卡可见，不触发 needsBase 引导）。
 */
export function computeConvertedAssetSummary(opts: {
  rows: ReadonlyArray<ReadAccount>
  base: string
  rates: ExchangeRatesResponse | null
  rateOverrides: ExchangeRateOverride[]
  t: (key: string) => string
}): ConvertedAssetSummary {
  const { rows, base, rates, rateOverrides, t } = opts
  if (rows.length === 0) return null

  const countedRows = rows.filter(isCountedInTotal)
  if (countedRows.length === 0) {
    const fallbackBase = (base || rows[0].currency || 'CNY').trim().toUpperCase()
    return {
      needsBase: false,
      base: fallbackBase,
      singleCurrency: true,
      netWorth: 0,
      assetTotal: 0,
      liabilityTotal: 0,
      mergedGroups: [],
      buckets: [],
      missing: [],
      rateDate: undefined,
    }
  }

  const byCur = splitByCurrency(countedRows)
  // 单币种一律折算到该唯一币种(折算率恒 1、零误差)—— 即使主币种已设且不同:
  // 否则单币种外币用户的汇率永远不会被拉(下方只在 ≥2 币种时拉),整币种会被
  // 剔成 0(#104 同族口径问题)。多币种用主币种;未设主币种则无从折算(needsBase)。
  const effectiveBase = (byCur.size === 1 ? [...byCur.keys()][0] : base).trim().toUpperCase()
  if (!effectiveBase) return { needsBase: true }
  // 单币种(effectiveBase 即本币 且 仅 1 种)不显汇率脚注 / ≈ 前缀。
  const singleCurrency = byCur.size === 1

  const buckets: CurrencyBucket[] = []
  let netWorth = 0
  let assetTotal = 0
  let liabilityTotal = 0
  const missing = new Set<string>()
  for (const [cur, curRows] of byCur) {
    const summary = computeCurrencySummary(curRows)
    // 详情 dialog 复用 CurrencyAssetCard,需要全部计入币种(含缺失汇率的)原样展示。
    buckets.push({
      currency: cur,
      summary,
      groups: computeTypeGroups(curRows, t),
    })
    const eff = effectiveRateToBase(cur, effectiveBase, rates, rateOverrides)
    if (!eff) {
      missing.add(cur)
      continue
    }
    netWorth += summary.netWorth * eff.rate
    assetTotal += summary.assetTotal * eff.rate
    liabilityTotal += summary.liabilityTotal * eff.rate
  }
  // donut 与上面总额同口径:mergeGroupsToBase 内部对缺失汇率币种同样剔除。
  const mergedGroups = mergeGroupsToBase(buckets, effectiveBase, rates, rateOverrides)
  return {
    needsBase: false,
    base: effectiveBase,
    // 单币种不带「按汇率折算」语义:不显 ≈ / 脚注(rateDate 置 undefined)。
    singleCurrency,
    netWorth,
    assetTotal,
    liabilityTotal,
    mergedGroups,
    buckets: buckets.sort(
      (a, b) =>
        b.summary.assetTotal +
        Math.abs(b.summary.liabilityTotal) -
        (a.summary.assetTotal + Math.abs(a.summary.liabilityTotal)),
    ),
    missing: [...missing].sort(),
    rateDate: singleCurrency ? undefined : rates?.rate_date,
  }
}

// 资产汇总卡内「构成 / 走势」tab 的设备级持久化(key/类型见 assetViewPrefs)。
// 默认 'composition'(资产页更看重当下构成,走势放第二个 tab)。
function readTrendOrComposition(): AssetView {
  try {
    return localStorage.getItem(ASSET_VIEW_KEY) === 'trend' ? 'trend' : 'composition'
  } catch {
    return 'composition'
  }
}

/**
 * 账户 / 资产页 —— 账户列表 + CRUD(无 delete,web 只支持创建/编辑)
 * + 账户详情 dialog(点卡片弹出该账户的交易列表,无限滚动)。
 *
 * tags 独立 fetch 一份,只为 AccountDetailDialog 里 TransactionList 渲染
 * tag chip 用 —— 不跟其它 page 共享,每次进入该页现拉。
 *
 * 已知回归:AccountDetailDialog 的附件预览(resolveAttachmentPreviewUrl /
 * onPreviewAttachment)本轮留空,预览功能待 "附件预览共享 hook" 独立 task。
 */
export function AccountsPage() {
  const t = useT()
  const toast = useToast()
  const navigate = useNavigate()
  const { token, profileMe } = useAuth()
  const { activeLedgerId, ledgers } = useLedgers()
  const { retryOnConflict, isWriteConflict } = useLedgerWrite()

  const base = profileMe?.primary_currency || ''
  const ownerLedgers = useMemo(
    () => ledgers.filter((ledger) => ledger.role === 'owner'),
    [ledgers],
  )
  const ownerWriteLedger = useMemo(
    () => resolveOwnerWriteLedger(ledgers, activeLedgerId),
    [ledgers, activeLedgerId],
  )
  const ownerWriteLedgerId = ownerWriteLedger?.ledger_id || ''
  const canManageAccounts = Boolean(ownerWriteLedgerId)

  // 主要数据走 PageDataCache —— 切走再切回来立刻显示上次的值,不闪烁。
  // rows 用 WorkspaceAccount(包含 tx_count / balance 等聚合字段),删除前需要
  // 看 tx_count 决定是否提示用户(对齐 mobile account_edit_page._delete)。
  const [rows, setRows] = usePageCache<WorkspaceAccount[]>('accounts:rows', [])
  const [tags, setTags] = usePageCache<WorkspaceTag[]>('accounts:tags', [])
  const [creditStatements, setCreditStatements] = usePageCache<Record<string, CreditCardStatement>>(
    'accounts:creditStatements',
    {},
  )
  const statementReqSeq = useRef(0)
  const [form, setForm] = useState<AccountForm>(accountDefaults())
  const [externalEditTrigger, setExternalEditTrigger] = useState<{
    seq: number
    focusField?: AccountEditFocusField
  } | null>(null)
  // 删除前的待确认账户。null = 无 pending。WorkspaceAccount 带 tx_count 字段,
  // confirm dialog 直接读它,不再发额外请求。
  const [pendingDelete, setPendingDelete] = useState<WorkspaceAccount | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [balanceAdjustment, setBalanceAdjustment] =
    useState<BalanceAdjustmentDraft | null>(null)

  // 分币种明细 dialog(折算汇总卡的「详情」入口;单币种时该卡不出详情按钮)。
  const [detailOpen, setDetailOpen] = useState(false)

  // 资产汇总卡内「构成 / 走势」tab(见 ASSET_VIEW_KEY)。设备级持久化。
  const [trendOrComposition, setTrendOrComposition] = useState<AssetView>(
    () => readTrendOrComposition(),
  )
  useEffect(() => {
    try {
      localStorage.setItem(ASSET_VIEW_KEY, trendOrComposition)
    } catch {
      // private mode / 超配额忽略
    }
  }, [trendOrComposition])

  // 多币种折算(只读卡)。主币种存在且账户币种 ≥2 种时,并行拉汇率 + 手动 override,
  // 任一失败置 null 不阻塞账户列表。单币种 / 无主币种则不渲染卡(零变化)。
  // key 带 base 维度:切换主币种后不会复用旧 base 的汇率缓存。
  const [rates, setRates] = usePageCache<ExchangeRatesResponse | null>(
    base ? `accounts:rates:${base}` : 'accounts:rates:',
    null,
  )
  const [rateOverrides, setRateOverrides] = usePageCache<ExchangeRateOverride[]>(
    base ? `accounts:rateOverrides:${base}` : 'accounts:rateOverrides:',
    [],
  )

  // 净资产趋势(回算每月累积净值,对齐 App 资产页净资产卡的 sparkline)。
  // 按当前账本分桶:切账本读对应桶,失败置 null 不阻塞账户列表(同 rates/overrides 容错)。
  const [netWorthHistory, setNetWorthHistory] = usePageCache<NetWorthHistory | null>(
    // 净值趋势是全局资产(所有账本所有账户),与账本无关 —— 缓存键不带 activeLedgerId。
    'accounts:netWorthHistory',
    null,
  )

  // detail 弹窗已迁到 GlobalEntityDialogs(AppShell 顶层),本页只负责
  // dispatch openDetailAccount 事件,弹窗在全局渲染。

  const notifyError = useCallback(
    (err: unknown) => toast.error(localizeError(err, t), t('notice.error')),
    [toast, t]
  )
  const notifySuccess = useCallback(
    (msg: string) => toast.success(msg, t('notice.success')),
    [toast, t]
  )

  const refresh = useCallback(async () => {
    try {
      const tzOffsetMinutes = -new Date().getTimezoneOffset()
      const [accountRows, tagRows, history] = await Promise.all([
        fetchWorkspaceAccounts(token, { limit: 500 }),
        fetchWorkspaceTags(token, { limit: 500 }),
        // 净值趋势是全局资产(账户为 user-global、跨所有账本),绝不按当前账本过滤 ——
        // 否则切到无交易的账本时趋势会空,而净资产卡(全局账户余额)仍有数据,口径不一致。
        fetchNetWorthHistory(token, { tzOffsetMinutes }).catch(() => null),
      ])
      setRows(accountRows)
      setTags(tagRows)
      setNetWorthHistory(history)

      // 信用卡本期账单在后台异步派生，不阻塞账户列表首屏渲染（SWR 缓存兜底）。
      const seq = ++statementReqSeq.current
      void loadCreditCardStatementsBatch(token, accountRows)
        .then((nextStatements) => {
          if (statementReqSeq.current === seq) {
            setCreditStatements(nextStatements)
          }
        })
        .catch(() => undefined)

      // 只有"主币种存在 + 计入总资产的账户涉及 ≥2 种币种"才需要折算卡。
      // 仅由不计入总资产的外币账户造成的伪多币种不得请求汇率或冲刷 accounts:rates:${base} 缓存。
      const distinct = distinctCountedCurrencies(accountRows)
      if (base && distinct.size >= 2) {
        const [r, o] = await Promise.all([
          fetchExchangeRates(token, base).catch(() => null),
          fetchExchangeRateOverrides(token).catch(() => [] as ExchangeRateOverride[]),
        ])
        setRates(r)
        setRateOverrides(o)
      } else {
        setRates(null)
        setRateOverrides([])
      }
    } catch (err) {
      notifyError(err)
    }
  }, [token, base, notifyError])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useSyncRefresh(() => {
    void refresh()
  })

  const populateEditForm = useCallback(
    (row: ReadAccount) => {
      const latest = rows.find((a) => a.id === row.id)
      const effectiveBalance = latest?.balance ?? (row as WorkspaceAccount).balance ?? row.initial_balance ?? 0
      const isLiability = LIABILITY_TYPES.has(row.account_type || '')
      setForm({
        editingId: row.id,
        editingOwnerUserId: row.created_by_user_id || '',
        name: row.name,
        account_type: row.account_type || '',
        currency: row.currency || '',
        // 按币种精度格式化(issue #165):服务端 balance 若带浮点尾差
        // (如 -7.275957614183426e-12),String() 直出会在「当前余额」输入框
        // 显示科学计数法;formatAmountInput 定长小数并归一负零。纯数字字符串
        // 不带千分位,onSave 的 Number() 解析与校验不受影响;
        // 负债账户(信用卡 / 贷款)按正数绝对值展示。
        initial_balance: formatAmountInput(
          isLiability ? Math.abs(effectiveBalance) : effectiveBalance,
          row.currency,
        ),
        credit_balance_state: effectiveBalance > 0 ? 'overpayment' : 'debt',
        note: row.note ?? '',
        credit_limit:
          row.credit_limit !== null && row.credit_limit !== undefined
            ? String(row.credit_limit)
            : '',
        billing_day:
          row.billing_day !== null && row.billing_day !== undefined
            ? String(row.billing_day)
            : '',
        payment_due_day:
          row.payment_due_day !== null && row.payment_due_day !== undefined
            ? String(row.payment_due_day)
            : '',
        billing_day_rule: normalizeBillingDayRule(row.billing_day_rule),
        bank_name: row.bank_name ?? '',
        card_last_four: row.card_last_four ?? '',
        hidden: row.hidden ?? false,
        exclude_from_total: row.exclude_from_total ?? false,
      })
    },
    [rows],
  )

  useEffect(() => {
    return onOpenEditAccount((target, focusField) => {
      populateEditForm(target)
      setExternalEditTrigger((prev) => ({ seq: (prev?.seq ?? 0) + 1, focusField }))
    })
  }, [populateEditForm])

  const onSave = async (): Promise<boolean> => {
    if (!ownerWriteLedgerId) {
      toast.error(t('accounts.error.ownerLedgerRequired'), t('notice.error'))
      return false
    }
    const trimmedName = form.name.trim()
    if (!trimmedName) {
      toast.error(t('accounts.error.nameRequired'), t('notice.error'))
      return false
    }
    // mobile account_edit_page 也禁止重名,跨端一致。编辑自己时跳过。
    const duplicate = rows.find(
      (row) =>
        (row.name || '').trim().toLowerCase() === trimmedName.toLowerCase() &&
        row.id !== form.editingId,
    )
    if (duplicate) {
      toast.error(t('accounts.error.nameDuplicate'), t('notice.error'))
      return false
    }
    const initialBalanceNum = Number(form.initial_balance || 0)
    const isLiability = LIABILITY_TYPES.has(form.account_type || '')
    if (!Number.isFinite(initialBalanceNum) || (isLiability && initialBalanceNum < 0)) {
      toast.error(t('accounts.error.balanceInvalid'), t('notice.error'))
      return false
    }
    // 信用卡日期校验:1-31,空字符串视作未填(null)。其他类型不要这两个字段,
    // 走 onFormChange 切换类型时已经清空,这里再 guard 一次。
    const billingDayNum =
      form.account_type === 'credit_card' && form.billing_day.trim()
        ? Number(form.billing_day)
        : null
    if (billingDayNum !== null && (!Number.isInteger(billingDayNum) || billingDayNum < 1 || billingDayNum > 31)) {
      toast.error(t('accounts.error.billingDayInvalid'), t('notice.error'))
      return false
    }
    const paymentDueDayNum =
      form.account_type === 'credit_card' && form.payment_due_day.trim()
        ? Number(form.payment_due_day)
        : null
    if (paymentDueDayNum !== null && (!Number.isInteger(paymentDueDayNum) || paymentDueDayNum < 1 || paymentDueDayNum > 31)) {
      toast.error(t('accounts.error.paymentDueDayInvalid'), t('notice.error'))
      return false
    }
    const creditLimitRaw = form.credit_limit.trim()
    const creditLimitNum =
      form.account_type === 'credit_card' && creditLimitRaw ? Number(creditLimitRaw) : null
    if (creditLimitNum !== null && (!Number.isFinite(creditLimitNum) || creditLimitNum <= 0)) {
      toast.error(t('accounts.error.creditLimitInvalid'), t('notice.error'))
      return false
    }
    const editing = rows.find((row) => row.id === form.editingId)
    if (editing && (editing.tx_count ?? 0) > 0 && editing.currency !== form.currency) {
      toast.error(t('accounts.error.currencyLocked'), t('notice.error'))
      return false
    }
    try {
      const isCreditCard = form.account_type === 'credit_card'
      const isBankOrCredit = isCreditCard || form.account_type === 'bank_card'
      const signedInitialBalance =
        isLiability && form.credit_balance_state === 'debt'
          ? (initialBalanceNum === 0 ? 0 : -initialBalanceNum)
          : initialBalanceNum
      const payload = {
        name: trimmedName,
        account_type: form.account_type || null,
        currency: form.currency || null,
        // 全账户统一流水模型:仅新建时写入 initial_balance;已有账户通过卡片上的
        // 统一「修改余额」弹窗调整基线或生成平账流水。
        ...(!form.editingId ? { initial_balance: signedInitialBalance } : {}),
        // 扩展字段:non-credit_card 类型显式传 null 清空 server 上残留的值;
        // bank_card / credit_card 才有 bank_name / card_last_four。
        note: form.note.trim() || null,
        credit_limit: isCreditCard ? creditLimitNum : null,
        billing_day: isCreditCard ? billingDayNum : null,
        payment_due_day: isCreditCard ? paymentDueDayNum : null,
        billing_day_rule: isCreditCard && billingDayNum !== null ? form.billing_day_rule : null,
        bank_name: isBankOrCredit ? form.bank_name.trim() || null : null,
        card_last_four: isBankOrCredit ? form.card_last_four.trim() || null : null,
        // 账户隐藏(issue #240):新建默认 false;编辑时带当前切换状态。
        hidden: form.hidden,
        // 不计入总资产(BeeCount #651):新建/编辑均可设置。
        exclude_from_total: form.exclude_from_total,
      }
      await retryOnConflict(ownerWriteLedgerId, (base) =>
        form.editingId
          ? updateAccount(token, ownerWriteLedgerId, form.editingId, base, payload)
          : createAccount(token, ownerWriteLedgerId, base, payload)
      )
      setForm(accountDefaults())
      await refresh()
      notifySuccess(form.editingId ? t('notice.accountUpdated') : t('notice.accountCreated'))
      return true
    } catch (err) {
      if (isWriteConflict(err)) {
        await refresh()
        notifyError(err)
        return false
      }
      notifyError(err)
      return false
    }
  }


  // 「已隐藏」分区卡片上的快捷「恢复」按钮 —— 不经编辑弹窗,直接 PATCH
  // hidden=false(对齐产品设计:恢复"即时生效,卡片回到在用分区")。
  // 入参用 ReadAccount(跟 AccountsPanel.onRestore 的回调签名对齐,只用得到 id)。
  const onRestore = async (row: ReadAccount) => {
    if (!ownerWriteLedgerId) {
      toast.error(t('accounts.error.ownerLedgerRequired'), t('notice.error'))
      return
    }
    try {
      await retryOnConflict(ownerWriteLedgerId, (base) =>
        updateAccount(token, ownerWriteLedgerId, row.id, base, { hidden: false }),
      )
      await refresh()
      notifySuccess(t('notice.accountRestored'))
    } catch (err) {
      if (isWriteConflict(err)) {
        await refresh()
      }
      notifyError(err)
    }
  }

  const openBalanceAdjustment = (row: ReadAccount) => {
    if (!ownerWriteLedgerId) {
      toast.error(t('accounts.error.ownerLedgerRequired'), t('notice.error'))
      return
    }
    const workspaceRow = rows.find((item) => item.id === row.id) || (row as WorkspaceAccount)
    const current = workspaceRow.balance ?? workspaceRow.initial_balance ?? 0
    const isLiability = LIABILITY_TYPES.has(row.account_type || '')
    const defaultExclude = DEFAULT_EXCLUDE_ADJUSTMENT_TYPES.has(row.account_type || '')
    setBalanceAdjustment({
      row: workspaceRow,
      target: formatAmountInput(isLiability ? Math.abs(current) : current, row.currency),
      overpayment: current > 0,
      current,
      difference: null,
      step: 'input',
      excludeFromStats: defaultExclude,
      excludeFromBudget: defaultExclude,
      targetLedgerId: ownerWriteLedgerId,
    })
  }

  const continueBalanceAdjustment = () => {
    if (!balanceAdjustment) return
    const isLiability = LIABILITY_TYPES.has(balanceAdjustment.row.account_type || '')
    const entered = Number(balanceAdjustment.target.trim())
    const target = isLiability
      ? (balanceAdjustment.overpayment ? entered : (entered === 0 ? 0 : -entered))
      : entered
    if (!Number.isFinite(target) || (isLiability && entered < 0)) {
      toast.error(t('accounts.error.balanceInvalid'), t('notice.error'))
      return
    }
    const difference = target - balanceAdjustment.current
    if (Math.abs(difference) < 0.0000001) {
      setBalanceAdjustment(null)
      toast.success(t('accounts.balance.adjust.unchanged'), t('notice.success'))
      return
    }
    setBalanceAdjustment({ ...balanceAdjustment, difference, step: 'choice' })
  }

  const commitBalanceAdjustment = async (createAdjustment: boolean) => {
    if (!balanceAdjustment || balanceAdjustment.difference === null) return
    const targetLedgerId = createAdjustment
      ? (ownerLedgers.some((ledger) => ledger.ledger_id === balanceAdjustment.targetLedgerId)
          ? balanceAdjustment.targetLedgerId
          : ownerWriteLedgerId)
      : ownerWriteLedgerId
    if (!targetLedgerId) {
      toast.error(t('accounts.error.ownerLedgerRequired'), t('notice.error'))
      return
    }
    const isLiability = LIABILITY_TYPES.has(balanceAdjustment.row.account_type || '')
    const entered = Number(balanceAdjustment.target.trim())
    const target = isLiability
      ? (balanceAdjustment.overpayment ? entered : (entered === 0 ? 0 : -entered))
      : entered
    try {
      // 余额可能在打开弹窗后被其它设备改过；提交前重新取快照，保证差额和
      // 基线计算使用同一份最新数据，而不是依赖弹窗打开时的旧值。
      const freshRows = await fetchWorkspaceAccounts(token, { limit: 500 })
      const row = freshRows.find((item) => item.id === balanceAdjustment.row.id)
      if (!row) throw new Error('account not found')
      const current = row.balance ?? row.initial_balance ?? 0
      const difference = target - current
      if (Math.abs(difference) < 0.0000001) {
        setBalanceAdjustment(null)
        notifySuccess(t('accounts.balance.adjust.unchanged'))
        return
      }
      if (createAdjustment) {
        const transactionType = difference > 0 ? 'income' : 'expense'
        const categories = await fetchWorkspaceCategories(token, {
          ledgerId: targetLedgerId,
          limit: 500,
        })
        let categoryId =
          categories.find(
            (category) =>
              category.name === BALANCE_SETTLEMENT_CATEGORY_NAME &&
              category.kind === transactionType,
          )?.id || null
        if (!categoryId) {
          const created = await retryOnConflict(targetLedgerId, (base) =>
            createCategory(token, targetLedgerId, base, {
              name: BALANCE_SETTLEMENT_CATEGORY_NAME,
              kind: transactionType,
              icon: BALANCE_SETTLEMENT_CATEGORY_ICON,
              icon_type: 'material',
            }),
          )
          categoryId = created.entity_id
        }
        if (!categoryId) {
          throw new Error('balance settlement category could not be created')
        }
        const ledgerBase = (
          ledgers.find((ledger) => ledger.ledger_id === targetLedgerId)?.currency || 'CNY'
        ).toUpperCase()
        const accountCurrency = (row.currency || ledgerBase).toUpperCase()
        const resolvedCurrencyFields = await resolveCurrencyFields({
          token,
          ledgerBase,
          currency: accountCurrency,
          amount: Math.abs(difference),
        })
        const currencyFields = resolvedCurrencyFields || {}
        await retryOnConflict(targetLedgerId, (base) =>
          createTransaction(token, targetLedgerId, base, {
            tx_type: transactionType,
            amount: Math.abs(difference),
            happened_at: new Date().toISOString(),
            note: `平账：${formatAmountInput(current, row.currency)} → ${formatAmountInput(target, row.currency)}`,
            category_name: BALANCE_SETTLEMENT_CATEGORY_NAME,
            category_kind: transactionType,
            category_id: categoryId,
            account_name: row.name,
            account_id: row.id,
            exclude_from_stats: balanceAdjustment.excludeFromStats,
            exclude_from_budget: balanceAdjustment.excludeFromBudget,
            ...currencyFields,
          }),
        )
      } else {
        const initial = row.initial_balance ?? 0
        const newInitialBalance = target - (current - initial)
        await retryOnConflict(targetLedgerId, (base) =>
          updateAccount(token, targetLedgerId, row.id, base, {
            initial_balance: newInitialBalance,
          }),
        )
      }
      setBalanceAdjustment(null)
      await refresh()
      notifySuccess(t('notice.accountUpdated'))
    } catch (err) {
      if (isWriteConflict(err)) await refresh()
      notifyError(err)
    }
  }

  // 删除流程:点删除按钮 → 弹 ConfirmDialog,dialog 里根据 tx_count 决定文案。
  // 跟 mobile account_edit_page._delete 对齐:有交易则警示总条数 + 红色按钮。
  const onConfirmDelete = async () => {
    if (!pendingDelete) return
    if (!ownerWriteLedgerId) {
      toast.error(t('accounts.error.ownerLedgerRequired'), t('notice.error'))
      return
    }
    setDeleting(true)
    try {
      await retryOnConflict(ownerWriteLedgerId, (base) =>
        deleteAccount(token, ownerWriteLedgerId, pendingDelete.id, base),
      )
      setPendingDelete(null)
      await refresh()
      notifySuccess(t('notice.accountDeleted'))
    } catch (err) {
      if (isWriteConflict(err)) {
        await refresh()
      }
      notifyError(err)
    } finally {
      setDeleting(false)
    }
  }

  // 资产汇总(统一折算视图):委托纯函数 computeConvertedAssetSummary。
  const converted = useMemo(
    () =>
      computeConvertedAssetSummary({
        rows,
        base,
        rates,
        rateOverrides,
        t,
      }),
    [base, rows, rates, rateOverrides, t],
  )

  return (
    <>
      {/* 资产汇总卡(统一折算视图)—— 四态:
          - converted===null(无账户):不出卡,账户空态由 AccountsPanel 内部引导。
          - converted.needsBase(多币种未设主币种):出「设置主币种」引导卡,按钮跳设置页。
          - 否则:折算汇总卡(净资产 + 资产/负债 + 构成/走势 tab)。多币种带 ≈ + 汇率脚注;
            单币种(rateDate 为空)不显 ≈ / 脚注 / 详情按钮(只有一种币种,无需明细)。
          分币种「每币种一张卡」整块已下线,统一并入本卡的折算口径。 */}
      {converted === null ? null : converted.needsBase ? (
        <Card className="bc-panel mb-4">
          <CardContent className="flex flex-col items-start gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 space-y-1">
              <p className="text-sm font-medium">{t('accounts.needBaseCurrency.title')}</p>
              <p className="text-xs text-muted-foreground">
                {t('accounts.needBaseCurrency.desc')}
              </p>
            </div>
            <Button
              size="sm"
              className="shrink-0"
              onClick={() =>
                navigate(routePath({ kind: 'app', ledgerId: '', section: 'settings-profile' }))
              }
            >
              {t('accounts.needBaseCurrency.action')}
            </Button>
          </CardContent>
        </Card>
      ) : (
        <Card className="bc-panel mb-4">
          <CardContent className="space-y-3 p-5">
            <div className="min-w-0 space-y-1">
              <p className="text-xs text-muted-foreground">
                {!converted.singleCurrency
                  ? t('accounts.converted.netWorth', { currency: converted.base })
                  : t('accounts.netWorth')}
              </p>
              <div className="flex items-baseline gap-1">
                {!converted.singleCurrency ? (
                  <span className="font-mono text-sm text-muted-foreground">≈</span>
                ) : null}
                <Amount
                  value={converted.netWorth}
                  currency={converted.base}
                  showCurrency
                  size="2xl"
                  bold
                  tone={converted.netWorth >= 0 ? 'positive' : 'negative'}
                />
              </div>
            </div>

            {/* 资产 / 负债两个小项(与净资产同口径:缺失汇率币种已剔除)。
                多币种带 ≈,单币种不带。 */}
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 px-3 py-2">
                <div className="text-[10px] uppercase tracking-wider text-emerald-600/80 dark:text-emerald-400/80">
                  {t('accounts.assets')}
                </div>
                <div className="mt-0.5 flex items-baseline gap-1">
                  {!converted.singleCurrency ? (
                    <span className="font-mono text-xs text-muted-foreground">≈</span>
                  ) : null}
                  <Amount
                    value={converted.assetTotal}
                    currency={converted.base}
                    size="lg"
                    bold
                    showCurrency
                    tone="positive"
                  />
                </div>
              </div>
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/5 px-3 py-2">
                <div className="text-[10px] uppercase tracking-wider text-rose-600/80 dark:text-rose-400/80">
                  {t('accounts.liabilities')}
                </div>
                <div className="mt-0.5 flex items-baseline gap-1">
                  {!converted.singleCurrency ? (
                    <span className="font-mono text-xs text-muted-foreground">≈</span>
                  ) : null}
                  <Amount
                    value={Math.abs(converted.liabilityTotal)}
                    currency={converted.base}
                    size="lg"
                    bold
                    showCurrency
                    tone="negative"
                  />
                </div>
              </div>
            </div>

            {/* 「构成 / 走势」tab —— 构成=各币种分组折算到主币种后按类型聚合
                (currency=base)的 donut(单币种即本币原值);走势=嵌入式净值走势图。
                选择设备级持久化(见 ASSET_VIEW_KEY)。无构成数据时构成 tab 退化为空。
                单币种 approx=false(不显 ≈),多币种 approx=true。 */}
            <div>
              <div className="mb-2 flex justify-end gap-1">
                {(['composition', 'trend'] as AssetView[]).map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setTrendOrComposition(v)}
                    className={`rounded-full px-2 py-0.5 text-[11px] ${
                      trendOrComposition === v
                        ? 'bg-primary/15 text-primary'
                        : 'text-muted-foreground'
                    }`}
                  >
                    {t(`accounts.trendOrComposition.${v}`)}
                  </button>
                ))}
              </div>
              {trendOrComposition === 'trend' ? (
                <NetWorthTrend data={netWorthHistory} embedded />
              ) : converted.mergedGroups.length > 0 ? (
                <AssetsCompositionMini
                  groups={converted.mergedGroups}
                  currency={converted.base}
                  showCurrency
                  embedded
                  approx={!converted.singleCurrency}
                />
              ) : null}
            </div>

            {/* 脚注 + 详情:仅多币种折算态出现(单币种 rateDate 为空,
                既无汇率脚注也无分币种明细可看)。 */}
            {!converted.singleCurrency ? (
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 pt-1">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                  {converted.rateDate ? <span className="text-[11px] text-muted-foreground">
                    {t('accounts.converted.footnote', { date: converted.rateDate })}
                  </span> : null}
                  {converted.missing.length > 0 ? (
                    <span className="text-[11px] text-amber-600 dark:text-amber-500">
                      {t('accounts.converted.missing', {
                        currencies: converted.missing.join(', '),
                      })}
                    </span>
                  ) : null}
                </div>
                <Button variant="outline" size="sm" onClick={() => setDetailOpen(true)}>
                  {t('accounts.converted.detail')}
                </Button>
              </div>
            ) : null}
          </CardContent>
        </Card>
      )}
      <AccountsPanel
        form={form}
        rows={rows}
        canManage={canManageAccounts}
        hideCurrencyCards
        creditStatements={creditStatements}
        externalEditTrigger={externalEditTrigger}
        onFormChange={setForm}
        onSave={onSave}
        onReset={() => setForm(accountDefaults())}
        onEdit={populateEditForm}
        onRestore={(row) => void onRestore(row)}
        onAdjustBalance={(row) => openBalanceAdjustment(row)}
        onClickAccount={(row) =>
          dispatchOpenDetailAccount(row as WorkspaceAccount, { defaultScope: 'all' })
        }
        onDelete={(row) => {
          if (!ownerWriteLedgerId) {
            toast.error(t('accounts.error.ownerLedgerRequired'), t('notice.error'))
            return
          }
          // 严格策略:有关联交易直接拒绝,不弹"是否强制删除"。先要求用户在
          // 详情页/交易页把这些交易改/删/迁走,账户回到 0 笔再来删。比 mobile
          // 现在的"warn + allow orphan"更严格 —— 避免误删导致一堆 ungrouped
          // 交易污染 ledger。
          const ws = rows.find((r) => r.id === row.id) || (row as WorkspaceAccount)
          if ((ws.tx_count ?? 0) > 0) {
            toast.error(
              t('accounts.delete.blockedByTransactions', {
                name: ws.name,
                count: ws.tx_count ?? 0,
              }),
              t('notice.error'),
            )
            return
          }
          setPendingDelete(ws)
        }}
      />
      <Dialog
        open={balanceAdjustment !== null}
        onOpenChange={(open) => {
          if (!open) setBalanceAdjustment(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('accounts.balance.adjust.title')}</DialogTitle>
          </DialogHeader>
          {balanceAdjustment ? (
            <div className="grid gap-3">
              {balanceAdjustment.step === 'input' ? (
                (() => {
                  const isLiability = LIABILITY_TYPES.has(
                    balanceAdjustment.row.account_type || '',
                  )
                  const isLoan = balanceAdjustment.row.account_type === 'loan'
                  const overpaymentKey = isLoan
                    ? 'accounts.loan.overpayment'
                    : 'accounts.credit.overpayment'
                  return (
                    <>
                      <div className="text-sm text-muted-foreground">
                        {isLiability && balanceAdjustment.current <= 0
                          ? t('accounts.balance.adjust.currentOwed', {
                              value: formatAmountInput(
                                Math.abs(balanceAdjustment.current),
                                balanceAdjustment.row.currency,
                              ),
                            })
                          : t('accounts.balance.adjust.current', {
                              value: formatAmountInput(
                                balanceAdjustment.current,
                                balanceAdjustment.row.currency,
                              ),
                            })}
                      </div>
                      <div className="space-y-1">
                        <Label>
                          {isLiability
                            ? t(
                                balanceAdjustment.overpayment
                                  ? overpaymentKey
                                  : 'accounts.bankcard.currentOwed',
                              )
                            : t('accounts.balance.adjust.target')}
                        </Label>
                        {isLiability ? (
                          <div className="flex gap-2">
                            <Button
                              type="button"
                              variant={!balanceAdjustment.overpayment ? 'default' : 'outline'}
                              onClick={() =>
                                setBalanceAdjustment({
                                  ...balanceAdjustment,
                                  overpayment: false,
                                })
                              }
                            >
                              {t('accounts.bankcard.currentOwed')}
                            </Button>
                            <Button
                              type="button"
                              variant={balanceAdjustment.overpayment ? 'default' : 'outline'}
                              onClick={() =>
                                setBalanceAdjustment({
                                  ...balanceAdjustment,
                                  overpayment: true,
                                })
                              }
                            >
                              {t(overpaymentKey)}
                            </Button>
                          </div>
                        ) : null}
                        <Input
                          autoFocus
                          inputMode="decimal"
                          value={balanceAdjustment.target}
                          onChange={(event) =>
                            setBalanceAdjustment({
                              ...balanceAdjustment,
                              target: event.target.value,
                            })
                          }
                        />
                        {isLoan ? (
                          <p className="text-xs text-muted-foreground">
                            {t('accounts.balance.adjust.loanDebtHint')}
                          </p>
                        ) : null}
                      </div>
                    </>
                  )
                })()
              ) : (
                (() => {
                  const effectiveAdjustLedgerId = ownerLedgers.some(
                    (ledger) => ledger.ledger_id === balanceAdjustment.targetLedgerId,
                  )
                    ? balanceAdjustment.targetLedgerId
                    : ownerWriteLedgerId
                  const selectedAdjustLedger =
                    ownerLedgers.find((ledger) => ledger.ledger_id === effectiveAdjustLedgerId) ??
                    ownerWriteLedger
                  return (
                    <>
                      <div className="text-sm">
                        {t('accounts.balance.adjust.difference', {
                          value: formatAmountInput(
                            balanceAdjustment.difference ?? 0,
                            balanceAdjustment.row.currency,
                          ),
                        })}
                      </div>
                      <p className="text-sm text-muted-foreground">
                        {t('accounts.balance.adjust.choiceHint')}
                      </p>
                      {ownerLedgers.length > 1 || selectedAdjustLedger?.is_shared ? (
                        <div className="space-y-1.5">
                          <Label>{t('accounts.balance.adjust.targetLedger')}</Label>
                          {ownerLedgers.length > 1 ? (
                            <Select
                              value={effectiveAdjustLedgerId}
                              onValueChange={(value) =>
                                setBalanceAdjustment({
                                  ...balanceAdjustment,
                                  targetLedgerId: value,
                                })
                              }
                            >
                              <SelectTrigger>
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {ownerLedgers.map((ledger) => (
                                  <SelectItem key={ledger.ledger_id} value={ledger.ledger_id}>
                                    {ledger.is_shared
                                      ? `${ledger.ledger_name} (${t('ledgers.shared')})`
                                      : ledger.ledger_name}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          ) : (
                            <div className="rounded-md border border-border/60 bg-muted/30 px-3 py-2 text-sm">
                              {selectedAdjustLedger
                                ? selectedAdjustLedger.is_shared
                                  ? `${selectedAdjustLedger.ledger_name} (${t('ledgers.shared')})`
                                  : selectedAdjustLedger.ledger_name
                                : ''}
                            </div>
                          )}
                          {selectedAdjustLedger?.is_shared ? (
                            <p className="text-xs text-amber-600 dark:text-amber-500">
                              {t('accounts.balance.adjust.targetLedgerSharedHint')}
                            </p>
                          ) : null}
                        </div>
                      ) : null}
                      <div className="space-y-2 rounded-lg border border-border/60 bg-muted/20 p-3">
                        <label className="flex cursor-pointer items-center justify-between gap-3 text-sm">
                          <span>{t('accounts.balance.adjust.excludeFromStats')}</span>
                          <input
                            type="checkbox"
                            className="h-4 w-4 accent-primary"
                            checked={balanceAdjustment.excludeFromStats}
                            onChange={(event) =>
                              setBalanceAdjustment({
                                ...balanceAdjustment,
                                excludeFromStats: event.target.checked,
                              })
                            }
                          />
                        </label>
                        <label className="flex cursor-pointer items-center justify-between gap-3 text-sm">
                          <span>{t('accounts.balance.adjust.excludeFromBudget')}</span>
                          <input
                            type="checkbox"
                            className="h-4 w-4 accent-primary"
                            checked={balanceAdjustment.excludeFromBudget}
                            onChange={(event) =>
                              setBalanceAdjustment({
                                ...balanceAdjustment,
                                excludeFromBudget: event.target.checked,
                              })
                            }
                          />
                        </label>
                        <p className="text-xs text-muted-foreground">
                          {t('accounts.balance.adjust.excludeHint')}
                        </p>
                      </div>
                    </>
                  )
                })()
              )}
            </div>
          ) : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => setBalanceAdjustment(null)}>
              {t('dialog.cancel')}
            </Button>
            {balanceAdjustment?.step === 'input' ? (
              <Button onClick={continueBalanceAdjustment}>
                {t('common.next')}
              </Button>
            ) : (
              <>
                <Button variant="outline" onClick={() => void commitBalanceAdjustment(false)}>
                  {t('accounts.balance.adjust.baseline')}
                </Button>
                <Button onClick={() => void commitBalanceAdjustment(true)}>
                  {t('accounts.balance.adjust.transaction')}
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {/* AccountDetailDialog 已迁到 GlobalEntityDialogs */}
      {/* 删除确认 — 有 tx 时显示 warning 文案 + count(对齐 mobile);无 tx
          就普通确认。dialog confirm 后调 deleteAccount,server 端会 silent
          orphan 关联交易(snapshot_mutator.delete_account 已实现 strip
          accountName)—— 跟 mobile 同款语义。 */}
      <ConfirmDialog
        open={pendingDelete !== null}
        onCancel={() => {
          if (!deleting) setPendingDelete(null)
        }}
        onConfirm={() => void onConfirmDelete()}
        loading={deleting}
        title={t('dialog.confirm')}
        description={t('accounts.delete.confirmMessage', { name: pendingDelete?.name || '' })}
        confirmText={t('common.delete')}
        confirmVariant="destructive"
      />
      {/* 分币种明细 dialog —— 折算汇总卡(多币种态)的「详情」入口,复用
          CurrencyAssetCard 按网格逐币种渲染(含缺失汇率币种,原样不折算)。
          needsBase / 单币种态不会打开此 dialog。 */}
      <Dialog open={detailOpen} onOpenChange={setDetailOpen}>
        <DialogContent className="max-h-[88vh] w-[92vw] max-w-3xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t('accounts.converted.detailTitle')}</DialogTitle>
          </DialogHeader>
          {converted && !converted.needsBase ? (
            <div className="grid gap-3 sm:grid-cols-2">
              {converted.buckets.map((entry) => (
                <CurrencyAssetCard key={entry.currency} entry={entry} />
              ))}
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  )
}
