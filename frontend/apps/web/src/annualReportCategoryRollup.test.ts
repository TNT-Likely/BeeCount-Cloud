import { describe, expect, it } from 'vitest'
import { aggregate } from '../../../packages/web-features/src/features/annual-report/data/aggregate'
import type {
  AnnualReportCategoryRef,
  TransactionLite,
} from '../../../packages/web-features/src/features/annual-report/data/types'

const ledger = { id: 'lg1', name: '日常', currency: 'CNY' }

function makeTx(
  id: string,
  partial: Partial<TransactionLite> & Pick<TransactionLite, 'txType' | 'amount'>,
): TransactionLite {
  return {
    id,
    happenedAt: '2026-06-15T08:00:00.000Z',
    note: null,
    categoryId: null,
    categoryName: null,
    categoryKind: partial.txType,
    accountName: null,
    tagsList: [],
    ...partial,
  }
}

describe('annual-report L1 category rollup', () => {
  const categories: AnnualReportCategoryRef[] = [
    { id: 'cat_food', name: '餐饮', kind: 'expense', level: 1, parentSyncId: null, parentName: null },
    { id: 'cat_delivery', name: '外卖', kind: 'expense', level: 2, parentSyncId: 'cat_food', parentName: '餐饮' },
    { id: 'cat_coffee', name: '咖啡', kind: 'expense', level: 2, parentSyncId: 'cat_food', parentName: '餐饮' },
    { id: 'cat_transit', name: '交通', kind: 'expense', level: 1, parentSyncId: null, parentName: null },
    { id: 'cat_salary', name: '工资', kind: 'income', level: 1, parentSyncId: null, parentName: null },
    { id: 'cat_bonus', name: '奖金', kind: 'income', level: 2, parentSyncId: 'cat_salary', parentName: '工资' },
  ]

  it('rolls up L2 subcategories and direct parent transactions into L1 parent totals', () => {
    const txs: TransactionLite[] = [
      makeTx('t1', { txType: 'expense', amount: 100, categoryId: 'cat_food', categoryName: '餐饮' }),
      makeTx('t2', { txType: 'expense', amount: 60, categoryId: 'cat_delivery', categoryName: '外卖' }),
      makeTx('t3', { txType: 'expense', amount: 40, categoryId: 'cat_coffee', categoryName: '咖啡' }),
      makeTx('t4', { txType: 'expense', amount: 50, categoryId: 'cat_transit', categoryName: '交通' }),
      makeTx('t5', { txType: 'income', amount: 10000, categoryId: 'cat_salary', categoryName: '工资' }),
      makeTx('t6', { txType: 'income', amount: 2000, categoryId: 'cat_bonus', categoryName: '奖金' }),
    ]

    const report = aggregate({ thisYearTxs: txs, prevYearTxs: [], year: 2026, ledger, categories })
    expect(report.topExpenseCategories).toHaveLength(2)
    expect(report.topExpenseCategories[0]).toMatchObject({ name: '餐饮', total: 200, count: 3 })
    expect(report.topExpenseCategories[0].percent).toBeCloseTo(80, 5)
    expect(report.topExpenseCategories[1]).toMatchObject({ name: '交通', total: 50, count: 1 })

    expect(report.topIncomeCategories).toHaveLength(1)
    expect(report.topIncomeCategories[0]).toMatchObject({ name: '工资', total: 12000, count: 2, percent: 100 })
  })

  it('falls back to legacy categoryName when categoryId is missing', () => {
    const txs: TransactionLite[] = [
      makeTx('t1', { txType: 'expense', amount: 75, categoryId: null, categoryName: '外卖' }),
      makeTx('t2', { txType: 'expense', amount: 25, categoryId: null, categoryName: '餐饮' }),
    ]
    const report = aggregate({ thisYearTxs: txs, prevYearTxs: [], year: 2026, ledger, categories })
    expect(report.topExpenseCategories).toEqual([
      { name: '餐饮', total: 100, count: 2, percent: 100 },
    ])
  })

  it('preserves renamed parent name by resolving parentSyncId instead of stale parentName', () => {
    const renamedCats: AnnualReportCategoryRef[] = [
      { id: 'cat_food', name: '伙食', kind: 'expense', level: 1, parentSyncId: null, parentName: null },
      { id: 'cat_delivery', name: '外卖', kind: 'expense', level: 2, parentSyncId: 'cat_food', parentName: '旧餐饮名' },
    ]
    const txs: TransactionLite[] = [
      makeTx('t1', { txType: 'expense', amount: 45, categoryId: 'cat_delivery', categoryName: '外卖' }),
    ]
    const report = aggregate({ thisYearTxs: txs, prevYearTxs: [], year: 2026, ledger, categories: renamedCats })
    expect(report.topExpenseCategories[0].name).toBe('伙食')
  })
})
