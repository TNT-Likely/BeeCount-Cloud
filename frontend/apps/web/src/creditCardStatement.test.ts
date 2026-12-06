import {
  clampCreditCalendarDay,
  computeCreditCardStatementFromBalanceAndRecentRows,
  computeCreditCardStatementFromRows,
  formatCreditCycleRange,
  normalizeBillingDayRule,
  resolveBillingDayRuleSource,
  resolveLatestCreditBillingCycle,
  type CreditCardTxInput,
} from '@beecount/web-features'
import { describe, expect, it } from 'vitest'

function localIso(
  year: number,
  month1Based: number,
  day: number,
  hour = 0,
  minute = 0,
): string {
  return new Date(year, month1Based - 1, day, hour, minute, 0, 0).toISOString()
}

function serverBalanceAndCount(
  initialBalance: number,
  accountSyncId: string,
  txs: CreditCardTxInput[],
): { balance: number; txCount: number } {
  let balance = initialBalance
  let txCount = 0
  for (const tx of txs) {
    if (tx.tx_type === 'income' && tx.account_id === accountSyncId) {
      balance += tx.amount
      txCount += 1
    } else if (tx.tx_type === 'expense' && tx.account_id === accountSyncId) {
      balance -= tx.amount
      txCount += 1
    } else if (tx.tx_type === 'transfer') {
      const fromId = tx.from_account_id ?? tx.account_id ?? null
      const toId = tx.to_account_id ?? null
      if (fromId === accountSyncId) {
        balance -= tx.amount
        txCount += 1
      }
      if (toId === accountSyncId) {
        balance += tx.amount
        txCount += 1
      }
    }
  }
  return { balance, txCount }
}

describe('creditCardStatement golden suite (App PR #701 parity)', () => {
  describe('归属偏好归一化与回退', () => {
    it('未同步/未设置/异常值一律回退 next_cycle（计入下期）', () => {
      expect(normalizeBillingDayRule(undefined)).toBe('next_cycle')
      expect(normalizeBillingDayRule(null)).toBe('next_cycle')
      expect(normalizeBillingDayRule('')).toBe('next_cycle')
      expect(normalizeBillingDayRule('unknown')).toBe('next_cycle')
      expect(normalizeBillingDayRule('next_cycle')).toBe('next_cycle')
      expect(normalizeBillingDayRule('current_cycle')).toBe('current_cycle')

      expect(resolveBillingDayRuleSource(null)).toBe('default')
      expect(resolveBillingDayRuleSource(undefined)).toBe('default')
      expect(resolveBillingDayRuleSource('next_cycle')).toBe('synced')
      expect(resolveBillingDayRuleSource('current_cycle')).toBe('synced')
    })
  })

  describe('账期边界与月末日期对齐', () => {
    it('默认口径（账单日当天计入下期）与切换口径（计入本期）边界精确切分', () => {
      const now = new Date(2026, 11, 6, 10, 0) // 2026-12-06 10:00
      const nextCycle = resolveLatestCreditBillingCycle({
        billingDay: 5,
        paymentDueDay: 23,
        rule: 'next_cycle',
        now,
      })
      expect(nextCycle.start).toEqual(new Date(2026, 10, 5))
      expect(nextCycle.endExclusive).toEqual(new Date(2026, 11, 5))
      expect(nextCycle.displayEndDate).toEqual(new Date(2026, 11, 4))
      expect(nextCycle.statementDate).toEqual(new Date(2026, 11, 5))
      expect(nextCycle.dueDate).toEqual(new Date(2026, 11, 23))
      expect(nextCycle.daysUntilDue).toBe(17)
      expect(formatCreditCycleRange(nextCycle)).toBe('11/05 – 12/04')

      const currentCycle = resolveLatestCreditBillingCycle({
        billingDay: 5,
        paymentDueDay: 23,
        rule: 'current_cycle',
        now,
      })
      expect(currentCycle.start).toEqual(new Date(2026, 10, 6))
      expect(currentCycle.endExclusive).toEqual(new Date(2026, 11, 6))
      expect(currentCycle.displayEndDate).toEqual(new Date(2026, 11, 5))
      expect(currentCycle.statementDate).toEqual(new Date(2026, 11, 5))
      expect(currentCycle.daysUntilDue).toBe(17)
      expect(formatCreditCycleRange(currentCycle)).toBe('11/06 – 12/05')
    })

    it('小月/闰年 29/30/31 日自动月末对齐，跨年周期与跨月还款日计算正确', () => {
      // clampCreditCalendarDay 覆盖 29/30/31
      expect(clampCreditCalendarDay(2026, 2, 29)).toEqual(new Date(2026, 1, 28))
      expect(clampCreditCalendarDay(2026, 2, 30)).toEqual(new Date(2026, 1, 28))
      expect(clampCreditCalendarDay(2026, 2, 31)).toEqual(new Date(2026, 1, 28))
      expect(clampCreditCalendarDay(2024, 2, 31)).toEqual(new Date(2024, 1, 29))
      expect(clampCreditCalendarDay(2026, 4, 31)).toEqual(new Date(2026, 3, 30))

      // 非闰年 2 月：billingDay=31 在 2026-03-02 查上期（2/28）
      const febNonLeap = resolveLatestCreditBillingCycle({
        billingDay: 31,
        paymentDueDay: 20,
        rule: 'next_cycle',
        now: new Date(2026, 2, 2),
      })
      expect(febNonLeap.start).toEqual(new Date(2026, 0, 31))
      expect(febNonLeap.endExclusive).toEqual(new Date(2026, 1, 28))
      expect(febNonLeap.daysUntilDue).toBe(18)

      // 闰年 2 月：2024-02-29
      const febLeap = resolveLatestCreditBillingCycle({
        billingDay: 31,
        paymentDueDay: 2,
        rule: 'next_cycle',
        now: new Date(2024, 1, 29),
      })
      expect(febLeap.start).toEqual(new Date(2024, 0, 31))
      expect(febLeap.endExclusive).toEqual(new Date(2024, 1, 29))
      expect(febLeap.dueDate).toEqual(new Date(2024, 2, 2))
      expect(febLeap.daysUntilDue).toBe(2)

      // 30 天小月：billingDay=31 在 2026-05-01 查 4 月账单（4/30）
      const apr30 = resolveLatestCreditBillingCycle({
        billingDay: 31,
        paymentDueDay: 31,
        rule: 'next_cycle',
        now: new Date(2026, 4, 1),
      })
      expect(apr30.start).toEqual(new Date(2026, 2, 31))
      expect(apr30.endExclusive).toEqual(new Date(2026, 3, 30))
      expect(apr30.dueDate).toEqual(new Date(2026, 4, 31))
      expect(apr30.daysUntilDue).toBe(30)

      // 跨年周期 12/26 – 01/25 且账单日 > 还款日（26 > 13）
      const crossYear = resolveLatestCreditBillingCycle({
        billingDay: 26,
        paymentDueDay: 13,
        rule: 'next_cycle',
        now: new Date(2027, 0, 27),
      })
      expect(crossYear.start).toEqual(new Date(2026, 11, 26))
      expect(crossYear.endExclusive).toEqual(new Date(2027, 0, 26))
      expect(crossYear.displayEndDate).toEqual(new Date(2027, 0, 25))
      expect(crossYear.dueDate).toEqual(new Date(2027, 1, 13))
      expect(crossYear.daysUntilDue).toBe(17)

      // 还款日当天倒计时为 0；未设还款日返回 null
      const dueToday = resolveLatestCreditBillingCycle({
        billingDay: 5,
        paymentDueDay: 23,
        rule: 'next_cycle',
        now: new Date(2026, 11, 23, 18, 0),
      })
      expect(dueToday.daysUntilDue).toBe(0)

      const noDue = resolveLatestCreditBillingCycle({
        billingDay: 5,
        paymentDueDay: null,
        rule: 'next_cycle',
        now: new Date(2026, 11, 6),
      })
      expect(noDue.dueDate).toBeNull()
      expect(noDue.daysUntilDue).toBeNull()
    })
  })

  describe('聚合计算与边界场景（与 App PR #701 逐例对照）', () => {
    const CARD = 'acc-cmb-visa'
    const BANK = 'acc-cmb-debit'

    it('合成数据精确验算：默认口径 ¥3,253.50，切换当期 ¥4,720.00，全量版与增量日期窗口版完全一致', () => {
      const txs: CreditCardTxInput[] = [
        // 上期结转：10/20 消费 520（严格早于 11/05 00:00）
        {
          tx_type: 'expense',
          amount: 520.0,
          account_id: CARD,
          from_account_id: null,
          to_account_id: null,
          happened_at: localIso(2026, 10, 20, 12, 0),
        },
        // 本期普通消费：4,620.00（11/15）
        {
          tx_type: 'expense',
          amount: 4620.0,
          account_id: CARD,
          from_account_id: null,
          to_account_id: null,
          happened_at: localIso(2026, 11, 15, 18, 30),
        },
        // 本期取现/转出：500.00（11/28，Cloud 归一化后 account_id=null, from_account_id=CARD）
        {
          tx_type: 'transfer',
          amount: 500.0,
          account_id: null,
          from_account_id: CARD,
          to_account_id: BANK,
          happened_at: localIso(2026, 11, 28, 9, 15),
        },
        // 本期退款：86.50（11/25）
        {
          tx_type: 'income',
          amount: 86.5,
          account_id: CARD,
          from_account_id: null,
          to_account_id: null,
          happened_at: localIso(2026, 11, 25, 14, 0),
        },
        // 周期内还款：2,300.00（11/20）
        {
          tx_type: 'transfer',
          amount: 2300.0,
          account_id: null,
          from_account_id: BANK,
          to_account_id: CARD,
          happened_at: localIso(2026, 11, 20, 10, 0),
        },
        // 账单日 12/05 当天消费：1,466.50
        {
          tx_type: 'expense',
          amount: 1466.5,
          account_id: CARD,
          from_account_id: null,
          to_account_id: null,
          happened_at: localIso(2026, 12, 5, 19, 20),
        },
      ]

      const now = new Date(2026, 11, 6, 9, 0) // 2026-12-06 09:00
      const { balance, txCount } = serverBalanceAndCount(0, CARD, txs)
      expect(balance).toBeCloseTo(-4720.0, 6)

      // 1) 默认口径（null 回退 next_cycle：账单日当天计入下期）
      const sNext = computeCreditCardStatementFromRows({
        accountSyncId: CARD,
        initialBalance: 0,
        billingDay: 5,
        paymentDueDay: 23,
        rule: null,
        transactions: txs,
        now,
      })!
      expect(sNext.rule).toBe('next_cycle')
      expect(sNext.ruleSource).toBe('default')
      expect(sNext.carryoverDebt).toBeCloseTo(520.0, 6)
      expect(sNext.normalExpense).toBeCloseTo(4620.0, 6)
      expect(sNext.cashOutExpense).toBeCloseTo(500.0, 6)
      expect(sNext.cycleExpense).toBeCloseTo(5120.0, 6)
      expect(sNext.hasCashOut).toBe(true)
      expect(sNext.refund).toBeCloseTo(86.5, 6)
      expect(sNext.repayment).toBeCloseTo(2300.0, 6)
      expect(sNext.statementDue).toBeCloseTo(3253.5, 6)
      expect(sNext.unbilledExpense).toBeCloseTo(1466.5, 6)
      expect(sNext.cycle.daysUntilDue).toBe(17)
      expect(sNext.isPaidOff).toBe(false)

      // 增量日期窗口版（只给 >= cycle.start 的流水 + server balance）结果完全一致
      const recentNext = txs.filter(
        (tx) => new Date(tx.happened_at).getTime() >= sNext.cycle.start.getTime(),
      )
      const sNextRecent = computeCreditCardStatementFromBalanceAndRecentRows({
        accountSyncId: CARD,
        currentBalance: balance,
        initialBalance: 0,
        accountTxCount: txCount,
        billingDay: 5,
        paymentDueDay: 23,
        rule: null,
        transactionsSinceCycleStart: recentNext,
        now,
      })!
      expect(sNextRecent.carryoverDebt).toBeCloseTo(sNext.carryoverDebt, 6)
      expect(sNextRecent.cycleExpense).toBeCloseTo(sNext.cycleExpense, 6)
      expect(sNextRecent.cashOutExpense).toBeCloseTo(sNext.cashOutExpense, 6)
      expect(sNextRecent.refund).toBeCloseTo(sNext.refund, 6)
      expect(sNextRecent.repayment).toBeCloseTo(sNext.repayment, 6)
      expect(sNextRecent.statementDue).toBeCloseTo(sNext.statementDue, 6)
      expect(sNextRecent.unbilledExpense).toBeCloseTo(sNext.unbilledExpense, 6)

      // 2) 切换口径（synced current_cycle：账单日当天计入本期）
      const sCurrent = computeCreditCardStatementFromRows({
        accountSyncId: CARD,
        initialBalance: 0,
        billingDay: 5,
        paymentDueDay: 23,
        rule: 'current_cycle',
        transactions: txs,
        now,
      })!
      expect(sCurrent.rule).toBe('current_cycle')
      expect(sCurrent.ruleSource).toBe('synced')
      expect(sCurrent.carryoverDebt).toBeCloseTo(520.0, 6)
      expect(sCurrent.cycleExpense).toBeCloseTo(6586.5, 6)
      expect(sCurrent.cashOutExpense).toBeCloseTo(500.0, 6)
      expect(sCurrent.statementDue).toBeCloseTo(4720.0, 6)
      expect(sCurrent.unbilledExpense).toBeCloseTo(0.0, 6)

      const recentCurrent = txs.filter(
        (tx) => new Date(tx.happened_at).getTime() >= sCurrent.cycle.start.getTime(),
      )
      const sCurrentRecent = computeCreditCardStatementFromBalanceAndRecentRows({
        accountSyncId: CARD,
        currentBalance: balance,
        initialBalance: 0,
        accountTxCount: txCount,
        billingDay: 5,
        paymentDueDay: 23,
        rule: 'current_cycle',
        transactionsSinceCycleStart: recentCurrent,
        now,
      })!
      expect(sCurrentRecent.statementDue).toBeCloseTo(4720.0, 6)
      expect(sCurrentRecent.unbilledExpense).toBeCloseTo(0.0, 6)
    })

    it('未设账单日或新卡无历史流水均返回 null 回退总欠款', () => {
      const now = new Date(2026, 11, 6)
      const sampleTx: CreditCardTxInput[] = [
        {
          tx_type: 'expense',
          amount: 100,
          account_id: CARD,
          from_account_id: null,
          to_account_id: null,
          happened_at: localIso(2026, 11, 20),
        },
      ]

      // 未设账单日
      expect(
        computeCreditCardStatementFromRows({
          accountSyncId: CARD,
          initialBalance: -800,
          billingDay: null,
          transactions: sampleTx,
          now,
        }),
      ).toBeNull()
      expect(
        computeCreditCardStatementFromBalanceAndRecentRows({
          accountSyncId: CARD,
          currentBalance: -900,
          initialBalance: -800,
          accountTxCount: 1,
          billingDay: null,
          transactionsSinceCycleStart: sampleTx,
          now,
        }),
      ).toBeNull()

      // 新卡无历史流水
      expect(
        computeCreditCardStatementFromRows({
          accountSyncId: CARD,
          initialBalance: -500,
          billingDay: 5,
          paymentDueDay: 23,
          transactions: [],
          now,
        }),
      ).toBeNull()
      expect(
        computeCreditCardStatementFromBalanceAndRecentRows({
          accountSyncId: CARD,
          currentBalance: -500,
          initialBalance: -500,
          accountTxCount: 0,
          billingDay: 5,
          paymentDueDay: 23,
          transactionsSinceCycleStart: [],
          now,
        }),
      ).toBeNull()
    })

    it('已还清/期初溢缴款、账单日后还款不冲减、未来交易不污染、同卡自转忽略', () => {
      const txs: CreditCardTxInput[] = [
        // 周期内消费 1100
        {
          tx_type: 'expense',
          amount: 1000.0,
          account_id: CARD,
          from_account_id: null,
          to_account_id: null,
          happened_at: localIso(2026, 11, 10),
        },
        {
          tx_type: 'expense',
          amount: 100.0,
          account_id: CARD,
          from_account_id: null,
          to_account_id: null,
          happened_at: localIso(2026, 11, 11),
        },
        // 同卡自转 300（必须忽略）
        {
          tx_type: 'transfer',
          amount: 300.0,
          account_id: null,
          from_account_id: CARD,
          to_account_id: CARD,
          happened_at: localIso(2026, 11, 13),
        },
        // 账单日后 12/06 还款 500（归下期，不冲减已出账本期应还）
        {
          tx_type: 'transfer',
          amount: 500.0,
          account_id: null,
          from_account_id: BANK,
          to_account_id: CARD,
          happened_at: localIso(2026, 12, 6, 8, 0),
        },
        // 未来日期 12/20 消费 888（不计入本期也不污染未出账，且增量版仍能准确反推期初）
        {
          tx_type: 'expense',
          amount: 888.0,
          account_id: CARD,
          from_account_id: null,
          to_account_id: null,
          happened_at: localIso(2026, 12, 20),
        },
      ]

      const now = new Date(2026, 11, 6, 12, 0)
      const initialBalance = 200.0 // 期初溢缴款 200
      const { balance, txCount } = serverBalanceAndCount(initialBalance, CARD, txs)

      const stmt = computeCreditCardStatementFromRows({
        accountSyncId: CARD,
        initialBalance,
        billingDay: 5,
        paymentDueDay: 23,
        rule: 'next_cycle',
        transactions: txs,
        now,
      })!
      expect(stmt.openingOverpayment).toBeCloseTo(200.0, 6)
      expect(stmt.carryoverDebt).toBe(0)
      expect(stmt.cycleExpense).toBeCloseTo(1100.0, 6)
      expect(stmt.cashOutExpense).toBe(0)
      expect(stmt.hasCashOut).toBe(false)
      expect(stmt.repayment).toBe(0)
      // -200 (期初溢缴) + 1100 (本期消费) = 900
      expect(stmt.statementDue).toBeCloseTo(900.0, 6)
      expect(stmt.unbilledExpense).toBe(0)

      // 增量版在含未来交易 + 账单日后还款 + 同卡自转时依然与全量版分文不差
      const stmtRecent = computeCreditCardStatementFromBalanceAndRecentRows({
        accountSyncId: CARD,
        currentBalance: balance,
        initialBalance,
        accountTxCount: txCount,
        billingDay: 5,
        paymentDueDay: 23,
        rule: 'next_cycle',
        transactionsSinceCycleStart: txs.filter(
          (tx) => new Date(tx.happened_at).getTime() >= stmt.cycle.start.getTime(),
        ),
        now,
      })!
      expect(stmtRecent.openingOverpayment).toBeCloseTo(200.0, 6)
      expect(stmtRecent.statementDue).toBeCloseTo(900.0, 6)
      expect(stmtRecent.unbilledExpense).toBe(0)

      // 周期内再还 1000 -> 超额还清，本期应还钳制为 0
      const paidTxs: CreditCardTxInput[] = [
        ...txs,
        {
          tx_type: 'transfer',
          amount: 1000.0,
          account_id: null,
          from_account_id: BANK,
          to_account_id: CARD,
          happened_at: localIso(2026, 11, 25),
        },
      ]
      const paid = computeCreditCardStatementFromRows({
        accountSyncId: CARD,
        initialBalance,
        billingDay: 5,
        paymentDueDay: 23,
        rule: 'next_cycle',
        transactions: paidTxs,
        now,
      })!
      expect(paid.statementDue).toBe(0)
      expect(paid.isPaidOff).toBe(true)
    })

    it('仅有一笔同卡自转且无其他历史流水时视为无有效交易返回 null', () => {
      const now = new Date(2026, 11, 6)
      const selfOnly: CreditCardTxInput[] = [
        {
          tx_type: 'transfer',
          amount: 300.0,
          account_id: null,
          from_account_id: CARD,
          to_account_id: CARD,
          happened_at: localIso(2026, 11, 13),
        },
      ]
      const { balance, txCount } = serverBalanceAndCount(-500, CARD, selfOnly)
      expect(
        computeCreditCardStatementFromRows({
          accountSyncId: CARD,
          initialBalance: -500,
          billingDay: 5,
          transactions: selfOnly,
          now,
        }),
      ).toBeNull()
      expect(
        computeCreditCardStatementFromBalanceAndRecentRows({
          accountSyncId: CARD,
          currentBalance: balance,
          initialBalance: -500,
          accountTxCount: txCount,
          billingDay: 5,
          transactionsSinceCycleStart: selfOnly,
          now,
        }),
      ).toBeNull()
    })

    it('兼容旧数据把转出账户写在 account_id 的 transfer 形态', () => {
      const now = new Date(2026, 11, 6)
      const legacyTransfer: CreditCardTxInput[] = [
        {
          tx_type: 'transfer',
          amount: 400.0,
          account_id: CARD,
          from_account_id: null,
          to_account_id: BANK,
          happened_at: localIso(2026, 11, 18),
        },
      ]
      const stmt = computeCreditCardStatementFromRows({
        accountSyncId: CARD,
        initialBalance: 0,
        billingDay: 5,
        paymentDueDay: 23,
        rule: 'next_cycle',
        transactions: legacyTransfer,
        now,
      })!
      expect(stmt.cashOutExpense).toBeCloseTo(400.0, 6)
      expect(stmt.hasCashOut).toBe(true)
      expect(stmt.statementDue).toBeCloseTo(400.0, 6)
    })
  })
})
