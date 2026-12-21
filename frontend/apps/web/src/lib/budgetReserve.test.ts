import { describe, expect, it } from 'vitest'
import { budgetCalendarDays, budgetReserveForPeriod, budgetSummary, reserveItems } from './budgetReserve'

describe('total budget reserve', () => {
  it('rejects a reserve from a different ledger period even with identical posted totals', () => {
    const start = new Date(2026, 11, 1)
    const end = new Date(2027, 0, 1)
    const response = { items: [], recurring_reserve: 50, period_start: start.toISOString(), period_end: end.toISOString() }
    expect(budgetReserveForPeriod(null, start, end)).toBeUndefined()
    expect(budgetReserveForPeriod(response, start, end)).toBe(50)
    expect(budgetReserveForPeriod(response, new Date(2026, 11, 12), end)).toBeUndefined()
    expect(budgetReserveForPeriod(response, start, new Date(2027, 0, 12))).toBeUndefined()
  })

  it('counts calendar dates including today through DST changes', () => {
    expect(budgetCalendarDays(new Date(2027, 2, 13, 23, 30), new Date(2027, 3, 1))).toBe(19)
    expect(budgetCalendarDays(new Date(2027, 10, 6, 0, 5), new Date(2027, 10, 8))).toBe(2)
  })

  it('does not change posted usage and releases the reserve when posted', () => {
    expect(budgetSummary(1000, 0, 30, false, 100).dailyAvailable).toBeCloseTo(1000 / 30)
    expect(budgetSummary(1000, 0, 30, true, 100)).toEqual({
      daysRemaining: 30, dailyAvailable: 30, reserved: 100, disposable: 900,
    })
    expect(budgetSummary(1000, 100, 30, true, 0).disposable).toBe(900)
  })

  it('keeps each scheduled debit and distinguishes an empty list from unavailable details', () => {
    const items = [
      { due_date: '2026-12-18', name: '音乐会员', amount: 20 },
      { due_date: '2026-12-21', name: '每周配送', amount: 15 },
      { due_date: '2026-12-28', name: '每周配送', amount: 15 },
      { due_date: '2027-01-10', name: '星河视频', amount: 50 },
    ]
    expect(reserveItems(100, items)).toEqual(items)
    expect(reserveItems(0, [])).toEqual([])
    expect(reserveItems(100)).toBeNull()
    expect(reserveItems(100, [])).toBeNull()
    expect(reserveItems(100, items.slice(1))).toBeNull()
    expect(reserveItems(20, [{ ...items[0], due_date: '2026-02-31' }])).toBeNull()
  })

  it('shows the shortfall but never a negative daily allowance', () => {
    expect(budgetSummary(1000, 950, 10, true, 100)).toMatchObject({
      dailyAvailable: 0, disposable: -50,
    })
    expect(budgetSummary(1000, 100, 0, true, 100).dailyAvailable).toBe(0)
  })

  it('does not treat an old server, unavailable rates or a failed load as zero', () => {
    for (const reserve of [undefined, null, NaN, -1]) {
      expect(budgetSummary(1000, 100, 10, true, reserve)).toMatchObject({
        reserved: null, disposable: null, dailyAvailable: null,
      })
    }
  })
})
