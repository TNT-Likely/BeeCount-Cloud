import {
  fetchWorkspaceTransactions,
  type WorkspaceAccount,
  type WorkspaceTransaction,
} from '@beecount/api-client'
import {
  computeCreditCardStatementFromBalanceAndRecentRows,
  normalizeBillingDayRule,
  resolveLatestCreditBillingCycle,
  type CreditCardStatement,
} from '@beecount/web-features'

const PAGE_LIMIT = 2000
const MAX_PAGES = 5

/**
 * 按 account_sync_id + date_from 拉取信用卡自周期起始以来的工作区交易（跨所有可见账本，
 * 与 `/read/workspace/accounts` 的 balance 口径一致）。
 */
export async function fetchAccountTransactionsSince(
  token: string,
  accountSyncId: string,
  dateFromIso: string,
): Promise<{ items: WorkspaceTransaction[]; truncated: boolean }> {
  const items: WorkspaceTransaction[] = []
  let offset = 0
  let truncated = false

  for (let pageIndex = 0; pageIndex < MAX_PAGES; pageIndex++) {
    const page = await fetchWorkspaceTransactions(token, {
      accountSyncId,
      dateFrom: dateFromIso,
      limit: PAGE_LIMIT,
      offset,
    })
    items.push(...page.items)
    if (items.length >= page.total || page.items.length < PAGE_LIMIT) {
      truncated = false
      break
    }
    offset += page.items.length
    if (pageIndex === MAX_PAGES - 1) {
      truncated = items.length < page.total
    }
  }

  return { items, truncated }
}

function isEligibleCreditCard(account: WorkspaceAccount): boolean {
  if ((account.account_type || '') !== 'credit_card') return false
  const day = account.billing_day
  return typeof day === 'number' && Number.isInteger(day) && day >= 1 && day <= 31
}

/**
 * 为单张信用卡派生本期账单摘要。
 *
 * - 未设账单日或无历史交易时直接返回 `null`（不额外发请求，UI 回退总欠款）。
 * - 偏好字段 `billing_day_rule` 未同步/未设置时自动回退默认 `'next_cycle'`（计入下期）。
 */
export async function loadCreditCardStatement(
  token: string,
  account: WorkspaceAccount,
  now: Date = new Date(),
): Promise<CreditCardStatement | null> {
  if (!isEligibleCreditCard(account)) return null

  const initialBalance = account.initial_balance ?? 0
  const currentBalance =
    typeof account.balance === 'number' && Number.isFinite(account.balance)
      ? account.balance
      : initialBalance

  // 新卡无交易记录时直接回退总欠款，省一次网络请求
  if (
    typeof account.tx_count === 'number' &&
    account.tx_count === 0 &&
    Math.abs(currentBalance - initialBalance) < 1e-9
  ) {
    return null
  }

  const rule = normalizeBillingDayRule(account.billing_day_rule)
  const cycle = resolveLatestCreditBillingCycle({
    billingDay: account.billing_day!,
    paymentDueDay: account.payment_due_day,
    rule,
    now,
  })

  const { items, truncated } = await fetchAccountTransactionsSince(
    token,
    account.id,
    cycle.start.toISOString(),
  )

  return computeCreditCardStatementFromBalanceAndRecentRows({
    accountSyncId: account.id,
    currentBalance,
    initialBalance,
    accountTxCount: account.tx_count,
    billingDay: account.billing_day,
    paymentDueDay: account.payment_due_day,
    rule: account.billing_day_rule,
    transactionsSinceCycleStart: items,
    now,
    truncated,
  })
}

/**
 * 批量派生列表页信用卡的本期账单摘要。单张卡请求失败不影响其他卡片。
 */
export async function loadCreditCardStatementsBatch(
  token: string,
  accounts: WorkspaceAccount[],
  now: Date = new Date(),
): Promise<Record<string, CreditCardStatement>> {
  const candidates = accounts.filter((a) => !a.hidden && isEligibleCreditCard(a))
  if (candidates.length === 0) return {}

  const settled = await Promise.allSettled(
    candidates.map(async (account) => {
      const statement = await loadCreditCardStatement(token, account, now)
      return [account.id, statement] as const
    }),
  )

  const result: Record<string, CreditCardStatement> = {}
  for (const item of settled) {
    if (item.status === 'fulfilled' && item.value[1]) {
      result[item.value[0]] = item.value[1]
    }
  }
  return result
}
