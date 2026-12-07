import type { CreditBillingDayRule, ReadTransaction } from '@beecount/api-client'

export type { CreditBillingDayRule }

/**
 * 信用卡账期边界（与 App 端 `lib/utils/credit_card_statement.dart` 口径严格对齐）。
 *
 * - `next_cycle`（默认）：账单日当天消费计入下一账期，半开区间 `[上个账单日 00:00, 本账单日 00:00)`。
 * - `current_cycle`：账单日当天消费计入本期账单，半开区间 `[上个账单日次日 00:00, 本账单日次日 00:00)`
 *   （等价自然日 `(上个账单日, 本账单日]`）。
 */
export type CreditBillingCycle = {
  /** 周期起始时刻（含，本地日历 00:00:00）。 */
  start: Date
  /** 周期截止时刻（不含，本地日历 00:00:00）。 */
  endExclusive: Date
  /** UI 展示的周期结束自然日（含，等于 `endExclusive - 1 天`）。 */
  displayEndDate: Date
  /** 本期出账日（如 2026-12-05）。 */
  statementDate: Date
  /** 下一次还款日（未设还款日时为 null）。 */
  dueDate: Date | null
  /** 距下一次还款日天数（0 表示今天是还款日；未设还款日时为 null）。 */
  daysUntilDue: number | null
}

/** 信用卡本期账单派生摘要（纯前端派生，与 App `CreditCardStatement` 逐字段对齐）。 */
export type CreditCardStatement = {
  accountSyncId: string
  cycle: CreditBillingCycle
  rule: CreditBillingDayRule
  /** 'synced' 表示来自服务端投影字段，'default' 表示偏好未同步/未设置时回退默认「计入下期」。 */
  ruleSource: 'synced' | 'default'
  /** 周期起始时刻 `cycle.start` 之前的账户有符号余额（欠款为负，溢缴为正）。 */
  openingBalance: number
  /** 带符号的上期结转：正值表示上期结转欠款，负值表示期初溢缴款。 */
  carryoverSigned: number
  /** 上期结转欠款（非负）。 */
  carryoverDebt: number
  /** 期初溢缴款（非负，正向抵减本期应还）。 */
  openingOverpayment: number
  /** 本期普通消费（`tx_type === 'expense'`）。 */
  normalExpense: number
  /** 本期取现/转出（`tx_type === 'transfer'` 且转出方为本卡、转入方非本卡）。 */
  cashOutExpense: number
  /** 本期消费总额 = 普通消费 + 取现/转出。 */
  cycleExpense: number
  /** 本期退款（`tx_type === 'income'`）。 */
  refund: number
  /** 周期内还款（`tx_type === 'transfer'` 且转入方为本卡、转出方非本卡）。 */
  repayment: number
  /** 本期应还 = max(0, 上期结转 + 本期消费 − 本期退款 − 周期内还款)。 */
  statementDue: number
  /** 出账日之后截至今日末的新增未出账消费（含取现/转出），作辅助参考。 */
  unbilledExpense: number
  /** 本期已还清（或无应还金额）。 */
  isPaidOff: boolean
  /** 是否包含需要单独标注的取现/转出。 */
  hasCashOut: boolean
  /** 参与计算的有效交易笔数（不含同卡自转）。 */
  totalTransactionCount: number
  /** 是否存在历史交易记录。 */
  hasHistory: boolean
  /** 若拉取流水超过分页安全上限被截断，标记为 true 供 UI 提示。 */
  truncated?: boolean
}

/** 供纯函数聚合的轻量交易输入，兼容 ReadTransaction / WorkspaceTransaction。 */
export type CreditCardTxInput = Pick<
  ReadTransaction,
  'tx_type' | 'amount' | 'happened_at' | 'account_id' | 'from_account_id' | 'to_account_id'
>

const EPSILON = 1e-9
const PAID_OFF_THRESHOLD = 0.005

function cleanZero(value: number): number {
  return Math.abs(value) < EPSILON ? 0 : value
}

function addLocalDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days)
}

function diffCalendarDays(target: Date, base: Date): number {
  const targetUtc = Date.UTC(target.getFullYear(), target.getMonth(), target.getDate())
  const baseUtc = Date.UTC(base.getFullYear(), base.getMonth(), base.getDate())
  return Math.round((targetUtc - baseUtc) / 86_400_000)
}

/** 归一化归属规则：仅识别 `'current_cycle'`，其余（含未同步 / null / undefined）一律回退 `'next_cycle'`。 */
export function normalizeBillingDayRule(raw?: string | null): CreditBillingDayRule {
  return raw === 'current_cycle' ? 'current_cycle' : 'next_cycle'
}

export function resolveBillingDayRuleSource(raw?: string | null): 'synced' | 'default' {
  return raw === 'current_cycle' || raw === 'next_cycle' ? 'synced' : 'default'
}

/**
 * 将 `(year, month1Based, day)` 对齐到合法的本地日期：
 * 支持 `month1Based` 跨年溢出/下溢（如 0 → 上年 12 月、13 → 次年 1 月），
 * 且对 29/30/31 遇小月/闰年按当月最后一天夹紧。
 */
export function clampCreditCalendarDay(year: number, month1Based: number, day: number): Date {
  const firstOfMonth = new Date(year, month1Based - 1, 1)
  const resolvedYear = firstOfMonth.getFullYear()
  const resolvedMonthIndex = firstOfMonth.getMonth()
  const daysInMonth = new Date(resolvedYear, resolvedMonthIndex + 1, 0).getDate()
  const clamped = Math.min(Math.max(Math.trunc(day), 1), daysInMonth)
  return new Date(resolvedYear, resolvedMonthIndex, clamped)
}

/** 计算指定参考时刻 `now` 对应的最近一期已出账单周期边界。 */
export function resolveLatestCreditBillingCycle(params: {
  billingDay: number
  paymentDueDay?: number | null
  rule?: CreditBillingDayRule | null
  now?: Date
}): CreditBillingCycle {
  const { billingDay, paymentDueDay } = params
  const rule = normalizeBillingDayRule(params.rule)
  const now = params.now ?? new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const month1Based = today.getMonth() + 1

  const thisMonthBilling = clampCreditCalendarDay(today.getFullYear(), month1Based, billingDay)

  let statementDate: Date
  let prevBilling: Date
  if (today.getTime() >= thisMonthBilling.getTime()) {
    statementDate = thisMonthBilling
    prevBilling = clampCreditCalendarDay(today.getFullYear(), month1Based - 1, billingDay)
  } else {
    statementDate = clampCreditCalendarDay(today.getFullYear(), month1Based - 1, billingDay)
    prevBilling = clampCreditCalendarDay(today.getFullYear(), month1Based - 2, billingDay)
  }

  let start: Date
  let endExclusive: Date
  if (rule === 'current_cycle') {
    // 账单日当天计入本期：等价自然日 (上个账单日, 本账单日]
    start = addLocalDays(prevBilling, 1)
    endExclusive = addLocalDays(statementDate, 1)
  } else {
    // 账单日当天计入下期：半开区间 [上个账单日 00:00, 本账单日 00:00)
    start = prevBilling
    endExclusive = statementDate
  }

  const displayEndDate = addLocalDays(endExclusive, -1)

  let dueDate: Date | null = null
  let daysUntilDue: number | null = null
  if (
    typeof paymentDueDay === 'number' &&
    Number.isInteger(paymentDueDay) &&
    paymentDueDay >= 1 &&
    paymentDueDay <= 31
  ) {
    const thisMonthDue = clampCreditCalendarDay(today.getFullYear(), month1Based, paymentDueDay)
    dueDate =
      today.getTime() <= thisMonthDue.getTime()
        ? thisMonthDue
        : clampCreditCalendarDay(today.getFullYear(), month1Based + 1, paymentDueDay)
    daysUntilDue = Math.max(0, diffCalendarDays(dueDate, today))
  }

  return {
    start,
    endExclusive,
    displayEndDate,
    statementDate,
    dueDate,
    daysUntilDue,
  }
}

function resolveTxEndpoints(
  tx: CreditCardTxInput,
  accountSyncId: string,
): { isFrom: boolean; isTo: boolean; isSelfTransfer: boolean } {
  const isTransfer = tx.tx_type === 'transfer'
  // Cloud ReadTxProjection 经 normalize_transaction_accounts 归一化后：
  // - transfer 使用 from_account_id / to_account_id，account_id 为 null；
  // - income / expense 使用 account_id；
  // 同时兼容旧/App 风格把转出账户写在 account_id 的测试或历史数据。
  const sourceAccountId = isTransfer
    ? (tx.from_account_id ?? tx.account_id ?? null)
    : (tx.account_id ?? null)
  const targetAccountId = isTransfer ? (tx.to_account_id ?? null) : null
  const isFrom = sourceAccountId === accountSyncId
  const isTo = targetAccountId === accountSyncId
  return { isFrom, isTo, isSelfTransfer: isTransfer && isFrom && isTo }
}

function txSignedBalanceDelta(tx: CreditCardTxInput, isFrom: boolean, isTo: boolean): number {
  let delta = 0
  if (isFrom) {
    if (tx.tx_type === 'income') delta += tx.amount
    else if (tx.tx_type === 'expense' || tx.tx_type === 'transfer') delta -= tx.amount
  }
  if (isTo && tx.tx_type === 'transfer') {
    delta += tx.amount
  }
  return delta
}

function buildStatementObject(params: {
  accountSyncId: string
  cycle: CreditBillingCycle
  rule: CreditBillingDayRule
  ruleSource: 'synced' | 'default'
  openingBalance: number
  normalExpense: number
  cashOutExpense: number
  refund: number
  repayment: number
  unbilledExpense: number
  totalTransactionCount: number
  truncated?: boolean
}): CreditCardStatement {
  const carryoverSigned = cleanZero(-params.openingBalance)
  const carryoverDebt = carryoverSigned > 0 ? carryoverSigned : 0
  const openingOverpayment = carryoverSigned < 0 ? -carryoverSigned : 0
  const cycleExpense = cleanZero(params.normalExpense + params.cashOutExpense)
  const rawDue = carryoverSigned + cycleExpense - params.refund - params.repayment
  const statementDue = rawDue <= EPSILON ? 0 : cleanZero(rawDue)
  return {
    accountSyncId: params.accountSyncId,
    cycle: params.cycle,
    rule: params.rule,
    ruleSource: params.ruleSource,
    openingBalance: cleanZero(params.openingBalance),
    carryoverSigned,
    carryoverDebt,
    openingOverpayment,
    normalExpense: cleanZero(params.normalExpense),
    cashOutExpense: cleanZero(params.cashOutExpense),
    cycleExpense,
    refund: cleanZero(params.refund),
    repayment: cleanZero(params.repayment),
    statementDue,
    unbilledExpense: cleanZero(params.unbilledExpense),
    isPaidOff: statementDue <= PAID_OFF_THRESHOLD,
    hasCashOut: params.cashOutExpense > PAID_OFF_THRESHOLD,
    totalTransactionCount: params.totalTransactionCount,
    hasHistory: params.totalTransactionCount > 0,
    ...(params.truncated ? { truncated: true } : {}),
  }
}

/**
 * 纯函数（全量历史流水版）：根据期初余额与完整流水列表计算单卡本期账单摘要。
 * 与 App 端 `computeCreditCardStatementFromRows` 逐行对齐。
 * 未设合法账单日或无有效历史流水时返回 `null`（UI 回退总欠款）。
 */
export function computeCreditCardStatementFromRows(params: {
  accountSyncId: string
  initialBalance: number
  billingDay: number | null | undefined
  paymentDueDay?: number | null
  rule?: CreditBillingDayRule | null
  transactions: Iterable<CreditCardTxInput>
  now?: Date
}): CreditCardStatement | null {
  const { accountSyncId, initialBalance, billingDay, paymentDueDay, transactions } = params
  if (
    typeof billingDay !== 'number' ||
    !Number.isInteger(billingDay) ||
    billingDay < 1 ||
    billingDay > 31
  ) {
    return null
  }
  const now = params.now ?? new Date()
  const rule = normalizeBillingDayRule(params.rule)
  const ruleSource = resolveBillingDayRuleSource(params.rule)
  const cycle = resolveLatestCreditBillingCycle({ billingDay, paymentDueDay, rule, now })
  const cycleStartMs = cycle.start.getTime()
  const cycleEndMs = cycle.endExclusive.getTime()
  const todayEndMs = addLocalDays(new Date(now.getFullYear(), now.getMonth(), now.getDate()), 1).getTime()

  let totalCount = 0
  let openingDelta = 0
  let normalExpense = 0
  let cashOutExpense = 0
  let refund = 0
  let repayment = 0
  let unbilledExpense = 0

  for (const tx of transactions) {
    const { isFrom, isTo, isSelfTransfer } = resolveTxEndpoints(tx, accountSyncId)
    if ((!isFrom && !isTo) || isSelfTransfer) continue
    const atMs = new Date(tx.happened_at).getTime()
    if (!Number.isFinite(atMs)) continue

    totalCount++
    if (atMs < cycleStartMs) {
      openingDelta += txSignedBalanceDelta(tx, isFrom, isTo)
    } else if (atMs < cycleEndMs) {
      if (isFrom) {
        if (tx.tx_type === 'expense') normalExpense += tx.amount
        else if (tx.tx_type === 'transfer') cashOutExpense += tx.amount
        else if (tx.tx_type === 'income') refund += tx.amount
      } else if (isTo && tx.tx_type === 'transfer') {
        repayment += tx.amount
      }
    } else if (atMs < todayEndMs) {
      if (isFrom && (tx.tx_type === 'expense' || tx.tx_type === 'transfer')) {
        unbilledExpense += tx.amount
      }
    }
  }

  if (totalCount === 0) return null

  return buildStatementObject({
    accountSyncId,
    cycle,
    rule,
    ruleSource,
    openingBalance: initialBalance + openingDelta,
    normalExpense,
    cashOutExpense,
    refund,
    repayment,
    unbilledExpense,
    totalTransactionCount: totalCount,
  })
}

/**
 * 纯函数（增量日期窗口版）：结合服务端 `/read/workspace/accounts` 已聚合的 `currentBalance`
 * 与 `/read/workspace/transactions?account_sync_id=<id>&date_from=<cycle.start>` 拉回的近期流水，
 * 以恒等式 `openingBalance = currentBalance - deltaSinceCycleStart` 精确反推上期结转，
 * 无需全量拉取数年历史流水，同时与全量版结果分文不差。
 */
export function computeCreditCardStatementFromBalanceAndRecentRows(params: {
  accountSyncId: string
  currentBalance: number
  initialBalance?: number | null
  accountTxCount?: number | null
  billingDay: number | null | undefined
  paymentDueDay?: number | null
  rule?: CreditBillingDayRule | null
  transactionsSinceCycleStart: Iterable<CreditCardTxInput>
  now?: Date
  truncated?: boolean
}): CreditCardStatement | null {
  const {
    accountSyncId,
    currentBalance,
    initialBalance,
    accountTxCount,
    billingDay,
    paymentDueDay,
    transactionsSinceCycleStart,
    truncated,
  } = params
  if (
    typeof billingDay !== 'number' ||
    !Number.isInteger(billingDay) ||
    billingDay < 1 ||
    billingDay > 31
  ) {
    return null
  }
  const now = params.now ?? new Date()
  const rule = normalizeBillingDayRule(params.rule)
  const ruleSource = resolveBillingDayRuleSource(params.rule)
  const cycle = resolveLatestCreditBillingCycle({ billingDay, paymentDueDay, rule, now })
  const cycleStartMs = cycle.start.getTime()
  const cycleEndMs = cycle.endExclusive.getTime()
  const todayEndMs = addLocalDays(new Date(now.getFullYear(), now.getMonth(), now.getDate()), 1).getTime()

  let recentValidCount = 0
  let recentSelfTransferCount = 0
  let deltaSinceCycleStart = 0
  let normalExpense = 0
  let cashOutExpense = 0
  let refund = 0
  let repayment = 0
  let unbilledExpense = 0

  for (const tx of transactionsSinceCycleStart) {
    const { isFrom, isTo, isSelfTransfer } = resolveTxEndpoints(tx, accountSyncId)
    if (!isFrom && !isTo) continue
    const atMs = new Date(tx.happened_at).getTime()
    if (!Number.isFinite(atMs) || atMs < cycleStartMs) continue
    if (isSelfTransfer) {
      recentSelfTransferCount++
      continue
    }

    recentValidCount++
    // 包含 [cycle.start, +∞) 全部交易（含未出账与未来日期），确保与 server currentBalance 精确抵消
    deltaSinceCycleStart += txSignedBalanceDelta(tx, isFrom, isTo)

    if (atMs < cycleEndMs) {
      if (isFrom) {
        if (tx.tx_type === 'expense') normalExpense += tx.amount
        else if (tx.tx_type === 'transfer') cashOutExpense += tx.amount
        else if (tx.tx_type === 'income') refund += tx.amount
      } else if (isTo && tx.tx_type === 'transfer') {
        repayment += tx.amount
      }
    } else if (atMs < todayEndMs) {
      if (isFrom && (tx.tx_type === 'expense' || tx.tx_type === 'transfer')) {
        unbilledExpense += tx.amount
      }
    }
  }

  // server workspace.py 里每条同卡自转在 transfer_from + transfer_to 各计 1 次（+2）
  const effectiveAccountTxCount =
    typeof accountTxCount === 'number'
      ? Math.max(0, accountTxCount - recentSelfTransferCount * 2)
      : recentValidCount
  const totalCount = Math.max(recentValidCount, effectiveAccountTxCount)
  const hasBalanceMovement =
    typeof initialBalance === 'number' && Math.abs(currentBalance - initialBalance) > EPSILON

  if (totalCount === 0 && !hasBalanceMovement) return null

  const openingBalance = currentBalance - deltaSinceCycleStart
  return buildStatementObject({
    accountSyncId,
    cycle,
    rule,
    ruleSource,
    openingBalance,
    normalExpense,
    cashOutExpense,
    refund,
    repayment,
    unbilledExpense,
    totalTransactionCount: Math.max(totalCount, hasBalanceMovement ? 1 : 0),
    truncated,
  })
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** 格式化为 `MM/DD`（如 `11/05`），对齐 App 端账期起止展示。 */
export function formatCreditMonthDay(date: Date): string {
  return `${pad2(date.getMonth() + 1)}/${pad2(date.getDate())}`
}

/** 格式化账单周期区间，如 `11/05 – 12/04`。 */
export function formatCreditCycleRange(cycle: CreditBillingCycle): string {
  return `${formatCreditMonthDay(cycle.start)} – ${formatCreditMonthDay(cycle.displayEndDate)}`
}
