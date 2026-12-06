import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { LocaleProvider } from '@beecount/ui'
import {
  AccountsPanel,
  accountDefaults,
  clampCreditCalendarDay,
  computeCreditCardStatementFromBalanceAndRecentRows,
  computeCreditCardStatementFromRows,
  formatCreditCycleRange,
  normalizeBillingDayRule,
  resolveBillingDayRuleSource,
  resolveLatestCreditBillingCycle,
  type CreditCardTxInput,
} from '@beecount/web-features'
import { describe, expect, it, vi } from 'vitest'

import { dictionaries } from './i18n'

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

    it('多币种非 CNY（USD 信用卡）：严格按卡片原币种 amount 聚合，忽略 native_amount 且不做汇率折算', () => {
      const USD_CARD = 'acc-chase-usd'
      const USD_BANK = 'acc-bofa-usd'
      // 模拟跨币种账本（本位币 CNY）下，每笔 USD 交易同时带 currency_code='USD' 与折算快照 native_amount（CNY）
      const usdTxs: Array<
        CreditCardTxInput & { currency_code?: string | null; native_amount?: number | null }
      > = [
        // 上期结转：$100.00（native_amount=725.00 CNY，绝不可混用）
        {
          tx_type: 'expense',
          amount: 100.0,
          currency_code: 'USD',
          native_amount: 725.0,
          account_id: USD_CARD,
          from_account_id: null,
          to_account_id: null,
          happened_at: localIso(2026, 10, 25, 14, 0),
        },
        // 本期普通消费：$250.00
        {
          tx_type: 'expense',
          amount: 250.0,
          currency_code: 'USD',
          native_amount: 1812.5,
          account_id: USD_CARD,
          from_account_id: null,
          to_account_id: null,
          happened_at: localIso(2026, 11, 14, 16, 0),
        },
        // 本期取现/转出：$50.00
        {
          tx_type: 'transfer',
          amount: 50.0,
          currency_code: 'USD',
          native_amount: 362.5,
          account_id: null,
          from_account_id: USD_CARD,
          to_account_id: USD_BANK,
          happened_at: localIso(2026, 11, 22, 9, 0),
        },
        // 本期退款：$20.00
        {
          tx_type: 'income',
          amount: 20.0,
          currency_code: 'USD',
          native_amount: 145.0,
          account_id: USD_CARD,
          from_account_id: null,
          to_account_id: null,
          happened_at: localIso(2026, 11, 26, 11, 0),
        },
        // 周期内还款：$80.00
        {
          tx_type: 'transfer',
          amount: 80.0,
          currency_code: 'USD',
          native_amount: 580.0,
          account_id: null,
          from_account_id: USD_BANK,
          to_account_id: USD_CARD,
          happened_at: localIso(2026, 11, 29, 10, 0),
        },
        // 账单日当天消费（默认计入下期）：$40.00
        {
          tx_type: 'expense',
          amount: 40.0,
          currency_code: 'USD',
          native_amount: 290.0,
          account_id: USD_CARD,
          from_account_id: null,
          to_account_id: null,
          happened_at: localIso(2026, 12, 5, 20, 0),
        },
      ]

      const now = new Date(2026, 11, 6, 10, 0)
      const { balance, txCount } = serverBalanceAndCount(0, USD_CARD, usdTxs)
      expect(balance).toBeCloseTo(-340.0, 6)

      const full = computeCreditCardStatementFromRows({
        accountSyncId: USD_CARD,
        initialBalance: 0,
        billingDay: 5,
        paymentDueDay: 23,
        rule: 'next_cycle',
        transactions: usdTxs,
        now,
      })!
      // $100 carryover + ($250 + $50) cycleExpense - $20 refund - $80 repayment = $300.00 USD
      expect(full.carryoverDebt).toBeCloseTo(100.0, 6)
      expect(full.cycleExpense).toBeCloseTo(300.0, 6)
      expect(full.cashOutExpense).toBeCloseTo(50.0, 6)
      expect(full.refund).toBeCloseTo(20.0, 6)
      expect(full.repayment).toBeCloseTo(80.0, 6)
      expect(full.statementDue).toBeCloseTo(300.0, 6)
      expect(full.unbilledExpense).toBeCloseTo(40.0, 6)

      const recent = computeCreditCardStatementFromBalanceAndRecentRows({
        accountSyncId: USD_CARD,
        currentBalance: balance,
        initialBalance: 0,
        accountTxCount: txCount,
        billingDay: 5,
        paymentDueDay: 23,
        rule: 'next_cycle',
        transactionsSinceCycleStart: usdTxs.filter(
          (tx) => new Date(tx.happened_at).getTime() >= full.cycle.start.getTime(),
        ),
        now,
      })!
      expect(recent.statementDue).toBeCloseTo(300.0, 6)
      expect(recent.unbilledExpense).toBeCloseTo(40.0, 6)
    })

    it('UTC ISO 时间戳与本地午夜半开区间 [start, endExclusive) 毫秒级边界精确切分', () => {
      const now = new Date(2026, 11, 6, 10, 0)
      const cycle = resolveLatestCreditBillingCycle({
        billingDay: 5,
        paymentDueDay: 23,
        rule: 'next_cycle',
        now,
      })
      const todayEndMs = new Date(2026, 11, 7, 0, 0, 0, 0).getTime()

      const boundaryTxs: CreditCardTxInput[] = [
        // 严格早于 cycle.start 1ms → 归入上期结转
        {
          tx_type: 'expense',
          amount: 11.0,
          account_id: CARD,
          from_account_id: null,
          to_account_id: null,
          happened_at: new Date(cycle.start.getTime() - 1).toISOString(),
        },
        // 恰好等于 cycle.start → 归入本期消费（左闭）
        {
          tx_type: 'expense',
          amount: 22.0,
          account_id: CARD,
          from_account_id: null,
          to_account_id: null,
          happened_at: new Date(cycle.start.getTime()).toISOString(),
        },
        // 严格早于 cycle.endExclusive 1ms → 归入本期消费
        {
          tx_type: 'expense',
          amount: 33.0,
          account_id: CARD,
          from_account_id: null,
          to_account_id: null,
          happened_at: new Date(cycle.endExclusive.getTime() - 1).toISOString(),
        },
        // 恰好等于 cycle.endExclusive → 归入未出账（右开）
        {
          tx_type: 'expense',
          amount: 44.0,
          account_id: CARD,
          from_account_id: null,
          to_account_id: null,
          happened_at: new Date(cycle.endExclusive.getTime()).toISOString(),
        },
        // 恰好等于次日 00:00 → 归入未来，不污染未出账
        {
          tx_type: 'expense',
          amount: 55.0,
          account_id: CARD,
          from_account_id: null,
          to_account_id: null,
          happened_at: new Date(todayEndMs).toISOString(),
        },
      ]

      const stmt = computeCreditCardStatementFromRows({
        accountSyncId: CARD,
        initialBalance: 0,
        billingDay: 5,
        paymentDueDay: 23,
        rule: 'next_cycle',
        transactions: boundaryTxs,
        now,
      })!
      expect(stmt.carryoverDebt).toBeCloseTo(11.0, 6)
      expect(stmt.cycleExpense).toBeCloseTo(55.0, 6) // 22 + 33
      expect(stmt.statementDue).toBeCloseTo(66.0, 6) // 11 + 55
      expect(stmt.unbilledExpense).toBeCloseTo(44.0, 6) // 仅 44，不含未来 55
    })
  })

  describe('未设账单日/还款日强提示 UI 渲染', () => {
    const noop = () => undefined

    it('未设账单日与仅缺还款日的信用卡卡片渲染显著警示与设置引导（三语）', () => {
      const now = new Date(2026, 11, 6, 10, 0)
      const stmtNoDue = computeCreditCardStatementFromRows({
        accountSyncId: 'cc-no-due',
        initialBalance: 0,
        billingDay: 5,
        paymentDueDay: null,
        rule: 'next_cycle',
        transactions: [
          {
            tx_type: 'expense',
            amount: 320,
            account_id: 'cc-no-due',
            from_account_id: null,
            to_account_id: null,
            happened_at: localIso(2026, 11, 18),
          },
        ],
        now,
      })!

      const rows = [
        {
          id: 'cc-no-bill',
          name: '广发备用卡',
          account_type: 'credit_card',
          currency: 'CNY',
          initial_balance: -800,
          balance: -800,
          credit_limit: 10000,
          billing_day: null,
          payment_due_day: null,
          last_change_id: 1,
        },
        {
          id: 'cc-no-due',
          name: '浦发白金卡',
          account_type: 'credit_card',
          currency: 'CNY',
          initial_balance: 0,
          balance: -320,
          credit_limit: 20000,
          billing_day: 5,
          payment_due_day: null,
          last_change_id: 1,
        },
      ]

      const renderForLocale = (locale: 'zh-CN' | 'zh-TW' | 'en') => {
        vi.stubGlobal('window', { localStorage: { getItem: () => locale } })
        try {
          return renderToStaticMarkup(
            createElement(
              LocaleProvider,
              { dictionaries },
              createElement(AccountsPanel, {
                form: accountDefaults(),
                rows,
                canManage: true,
                hideCurrencyCards: true,
                creditStatements: { 'cc-no-due': stmtNoDue },
                onFormChange: noop,
                onSave: async () => true,
                onReset: noop,
                onEdit: noop,
              }),
            ),
          )
        } finally {
          vi.unstubAllGlobals()
        }
      }

      const zhCNHtml = renderForLocale('zh-CN')
      expect(zhCNHtml).toContain('未设账单日')
      expect(zhCNHtml).toContain('去设置账单日')
      expect(zhCNHtml).toContain('未设还款日')

      const zhTWHtml = renderForLocale('zh-TW')
      expect(zhTWHtml).toContain('未設帳單日')
      expect(zhTWHtml).toContain('去設定帳單日')
      expect(zhTWHtml).toContain('未設還款日')

      const enHtml = renderForLocale('en')
      expect(enHtml).toContain('No billing day')
      expect(enHtml).toContain('Set billing day')
      expect(enHtml).toContain('No due day')
    })
  })
})
