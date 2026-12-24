import type { ExchangeRateOverride, ExchangeRatesResponse, ReadAccount, WorkspaceAccount } from '@beecount/api-client'
import { LocaleProvider } from '@beecount/ui'
import {
  ACCOUNT_ORDER,
  ACCOUNT_TYPE_COLORS,
  ACCOUNT_TYPE_GROUPS,
  ACCOUNT_TYPE_ICON_URL,
  AccountsPanel,
  DEFAULT_EXCLUDE_ADJUSTMENT_TYPES,
  accountBalance,
  accountDefaults,
  creditCardAmounts,
  convertPositiveAssetTotalsToBase,
  type AssetGroup,
  computeCurrencySummary,
  computeTypeGroups,
  convertTypeTotalsToBase,
  effectiveRateToBase,
  isCountedInTotal,
  mergeGroupsToBase,
  splitByCurrency
} from '@beecount/web-features'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { HomeTopAccounts } from './components/dashboard/HomeTopAccounts'
import { OverviewHero } from './components/dashboard/OverviewHero'
import { dictionaries } from './i18n'

/**
 * 资产页多币种聚合契约 —— 锁住"绝不跨币种相加"这条铁律。
 * 历史上这页裸加 balance 把不同币种当同币种加错了($1000 当 ¥1000)。
 *
 * 这些函数只读 account_type / currency / balance / initial_balance,其余 ReadAccount
 * 字段不参与聚合,所以用 partial 造数据再 cast,免得每条都填全。
 */
function acc(p: Partial<ReadAccount> & { balance?: number | null }): ReadAccount {
  return p as ReadAccount
}

describe('asset aggregation — 绝不跨币种相加', () => {
  it('未知账户类型归入其他分组而不会从资产列表消失', () => {
    const groups = computeTypeGroups(
      [acc({ name: 'Wallet', account_type: 'ewallet', balance: 12 })],
      (key) => key
    )
    expect(groups).toHaveLength(1)
    expect(groups[0].type).toBe('other')
    expect(groups[0].rows[0].name).toBe('Wallet')
  })

  it('splitByCurrency 按归一化币种码分组(缺省 CNY、大小写归一)', () => {
    const map = splitByCurrency([
      acc({ currency: 'CNY', balance: 100 }),
      acc({ currency: 'usd', balance: 5 }),
      acc({ currency: 'USD', balance: 7 }),
      acc({ currency: null, balance: 1 })
    ])
    expect([...map.keys()].sort()).toEqual(['CNY', 'USD'])
    expect(map.get('CNY')?.length).toBe(2)
    expect(map.get('USD')?.length).toBe(2)
  })

  it('accountBalance 优先 balance,回退 initial_balance', () => {
    expect(accountBalance(acc({ balance: 42, initial_balance: 1 }))).toBe(42)
    expect(accountBalance(acc({ balance: null, initial_balance: 9 }))).toBe(9)
    expect(accountBalance(acc({ initial_balance: 3 }))).toBe(3)
    expect(accountBalance(acc({}))).toBe(0)
  })

  it('computeCurrencySummary:资产负债都带符号,净值 = 资产 + 负债(对齐 mobile getNetWorthBreakdown)', () => {
    const s = computeCurrencySummary([
      acc({ account_type: 'cash', balance: 1000 }),
      acc({ account_type: 'bank_card', balance: -200 }), // 透支资产 → 扣减总资产
      acc({ account_type: 'credit_card', balance: -300 }), // 负债(欠款为负)
      acc({ account_type: 'loan', balance: -500 }) // 负债
    ])
    expect(s.assetTotal).toBe(800) // 1000 + (-200)
    expect(s.liabilityTotal).toBe(-800) // 带符号:−300 + −500,展示欠款时才 abs
    expect(s.netWorth).toBe(0) // 800 + (−800)
  })

  it('溢缴款:负债账户正余额**增加**净值,绝不反向当欠款扣减(历史 bug:abs 后减)', () => {
    // 复盘场景:脏数据把 76 万收入灌进信用卡,余额 +761779.84。app 端净资产
    // 正确地 +76 万,web 端旧逻辑 abs 后减、又扣 76 万,两端差 152 万。
    const s = computeCurrencySummary([
      acc({ account_type: 'cash', balance: 1_000_000 }),
      acc({ account_type: 'credit_card', balance: 761_779.84 }) // 溢缴/正余额负债
    ])
    expect(s.assetTotal).toBeCloseTo(1_761_779.84, 2)
    expect(s.liabilityTotal).toBe(0)
    expect(s.netWorth).toBeCloseTo(1_761_779.84, 2) // 加上,而不是 1_000_000 − 761_779.84
  })

  it('口径调整:信用卡溢缴计资产，不抵减贷款；仍保留原净值不变式', () => {
    const s = computeCurrencySummary([
      acc({ account_type: 'credit_card', balance: 100_000 }),
      acc({ account_type: 'loan', balance: -200_000 })
    ])
    expect(s.assetTotal).toBe(100_000)
    expect(s.liabilityTotal).toBe(-200_000)
    expect(Math.abs(s.liabilityTotal)).toBe(200_000) // 展示层口径
    expect(s.netWorth).toBe(-100_000)
  })

  it('每币种汇总各自独立 —— CNY 与 USD 不合并', () => {
    const rows = [
      acc({ account_type: 'cash', currency: 'CNY', balance: 2_472_500 }),
      acc({ account_type: 'cash', currency: 'USD', balance: 1200 }),
      acc({ account_type: 'credit_card', currency: 'USD', balance: -300 })
    ]
    const byCur = splitByCurrency(rows)
    const cny = computeCurrencySummary(byCur.get('CNY') ?? [])
    const usd = computeCurrencySummary(byCur.get('USD') ?? [])

    expect(cny.netWorth).toBe(2_472_500)
    expect(usd.assetTotal).toBe(1200)
    expect(usd.liabilityTotal).toBe(-300)
    expect(usd.netWorth).toBe(900)

    // 反例:旧 bug 的裸加会把 $ 当 ¥ 得到 2_473_400 这种错值。分币种后绝不会出现。
    const naiveWrong = rows.reduce((sum, r) => sum + accountBalance(r), 0)
    expect(naiveWrong).toBe(2_473_400)
    expect(cny.netWorth).not.toBe(naiveWrong)
  })
})

/**
 * effectiveRateToBase 契约 —— pin 住各边界分支的有意行为。
 *
 * 特别注意:override 存在但非法(非 finite / <=0)→ 返回 null,**不回落 auto**。
 * 这是有意行为:用户手动填了一个坏值,宁可让折算缺失也不静默用自动值混淆来源。
 */
describe('effectiveRateToBase', () => {
  // 构造辅助
  function auto(rates: Record<string, string>, rateDate = '2025-01-01'): ExchangeRatesResponse {
    return { rates, rate_date: rateDate } as ExchangeRatesResponse
  }
  function ov(base_currency: string, quote_currency: string, rate: string): ExchangeRateOverride {
    return { base_currency, quote_currency, rate } as ExchangeRateOverride
  }

  it('① quote === base → rate 1, source auto', () => {
    const result = effectiveRateToBase('CNY', 'CNY', null, [])
    expect(result).not.toBeNull()
    expect(result!.rate).toBe(1)
    expect(result!.source).toBe('auto')
  })

  it('② override 优先于 auto —— override rate 用于计算,source=manual', () => {
    const autoRates = auto({ USD: '7.2' })    // 1 CNY = 7.2 USD → auto: 1 USD = 1/7.2 CNY
    const overrides = [ov('CNY', 'USD', '7.5')] // 1 USD = 7.5 CNY (手动)
    const result = effectiveRateToBase('USD', 'CNY', autoRates, overrides)
    expect(result).not.toBeNull()
    expect(result!.rate).toBe(7.5)
    expect(result!.source).toBe('manual')
  })

  it('③ auto 取倒数 —— rates["USD"]="0.25" → 1 USD = 4 base', () => {
    // auto rates 存储的是 1 base = x quote,故 1 quote = 1/x base
    const autoRates = auto({ USD: '0.25' })  // 1 CNY = 0.25 USD → 1 USD = 4 CNY
    const result = effectiveRateToBase('USD', 'CNY', autoRates, [])
    expect(result).not.toBeNull()
    expect(result!.rate).toBeCloseTo(4)
    expect(result!.source).toBe('auto')
  })

  it('④ override 存在但非法(非 finite/<=0) → null,不回落 auto(有意行为,pin 住)', () => {
    const autoRates = auto({ USD: '7.2' })   // auto 有值
    const overrides = [ov('CNY', 'USD', 'bad')] // override rate 非法
    expect(effectiveRateToBase('USD', 'CNY', autoRates, overrides)).toBeNull()

    const overridesZero = [ov('CNY', 'USD', '0')]
    expect(effectiveRateToBase('USD', 'CNY', autoRates, overridesZero)).toBeNull()

    const overridesNeg = [ov('CNY', 'USD', '-1')]
    expect(effectiveRateToBase('USD', 'CNY', autoRates, overridesNeg)).toBeNull()
  })

  it('⑤ auto 缺失/非法 → null', () => {
    // auto 为 null
    expect(effectiveRateToBase('USD', 'CNY', null, [])).toBeNull()

    // auto 存在但该 quote 不在 rates 里
    expect(effectiveRateToBase('EUR', 'CNY', auto({ USD: '7.2' }), [])).toBeNull()

    // auto rates 值非法
    expect(effectiveRateToBase('USD', 'CNY', auto({ USD: 'NaN' }), [])).toBeNull()
    expect(effectiveRateToBase('USD', 'CNY', auto({ USD: '0' }), [])).toBeNull()
  })
})

/**
 * mergeGroupsToBase 契约 —— 折算汇总视图的「合并构成 donut」聚合。
 * 锁两点:① 各币种同类型折算后跨币种累加进主币种;② 缺失汇率的整币种**剔除**,
 * 绝不按 1 折入(与净资产/资产/负债折算同口径)。
 */
describe('mergeGroupsToBase — 折算合并构成', () => {
  function group(p: Partial<AssetGroup> & { value: number; currency?: string }): AssetGroup {
    return {
      type: p.type ?? 'cash',
      label: p.label ?? p.type ?? 'cash',
      color: p.color ?? '#000',
      isLiability: p.isLiability ?? false,
      rows: p.rows ?? [],
      subtotals: [{ currency: p.currency ?? 'CNY', value: p.value }]
    }
  }
  function auto(rates: Record<string, string>): ExchangeRatesResponse {
    return { rates, rate_date: '2025-01-01' } as ExchangeRatesResponse
  }

  it('各币种同类型按汇率折算后跨币种合并到主币种', () => {
    // base=CNY。USD 走 auto:1 CNY = 0.25 USD → 1 USD = 4 CNY。
    const buckets = [
      { currency: 'CNY', groups: [group({ type: 'cash', value: 1000, currency: 'CNY' })] },
      {
        currency: 'USD',
        groups: [
          group({ type: 'cash', value: 100, currency: 'USD' }), // ×4 = 400 CNY
          group({ type: 'bank_card', value: 50, currency: 'USD' }) // ×4 = 200 CNY
        ]
      }
    ]
    const merged = mergeGroupsToBase(buckets, 'CNY', auto({ USD: '0.25' }), [])
    const cash = merged.find((g) => g.type === 'cash')!
    const bank = merged.find((g) => g.type === 'bank_card')!
    // cash: 1000(CNY) + 100×4(USD) = 1400;输出单条 subtotal、币种为 base。
    expect(cash.subtotals).toHaveLength(1)
    expect(cash.subtotals[0].currency).toBe('CNY')
    expect(cash.subtotals[0].value).toBeCloseTo(1400)
    expect(bank.subtotals[0].value).toBeCloseTo(200)
  })

  it('缺失汇率的整币种被剔除,绝不按 1 折入', () => {
    // EUR 既无 override 也不在 auto.rates → 整币种丢弃。
    const buckets = [
      { currency: 'CNY', groups: [group({ type: 'cash', value: 1000, currency: 'CNY' })] },
      { currency: 'EUR', groups: [group({ type: 'cash', value: 999, currency: 'EUR' })] }
    ]
    const merged = mergeGroupsToBase(buckets, 'CNY', auto({ USD: '0.25' }), [])
    const cash = merged.find((g) => g.type === 'cash')!
    // 只剩 CNY 的 1000;EUR 的 999 既没按 1 加、也没生成新组。
    expect(cash.subtotals[0].value).toBe(1000)
    expect(cash.subtotals[0].value).not.toBe(1999)
  })
})

/**
 * convertTypeTotalsToBase 契约 —— 首页「资产构成」donut 的折算聚合(#104)。
 * 历史 bug:donut 把各账户 balance 按 1:1 裸加,$1000 当 ¥1000(issue #104
 * 的 11,500 = 10,000 CNY + 1,000 USD + 500 SGD)。这里锁住修复后的口径。
 */
describe('convertTypeTotalsToBase — donut 跨币种折算', () => {
  function auto(rates: Record<string, string>): ExchangeRatesResponse {
    return { rates, rate_date: '2025-01-01' } as ExchangeRatesResponse
  }

  it('issue #104 复现:多币种按汇率折算到主币种,绝不再出 11,500 这种裸加值', () => {
    // base=CNY;auto: 1 CNY = 0.25 USD(→1 USD=4 CNY)、1 CNY = 0.2 SGD(→1 SGD=5 CNY)。
    const rows = [
      acc({ account_type: 'cash', currency: 'CNY', balance: 10_000 }),
      acc({ account_type: 'bank_card', currency: 'USD', balance: 1_000 }),
      acc({ account_type: 'alipay', currency: 'SGD', balance: 500 })
    ]
    const { totals, missing } = convertTypeTotalsToBase(rows, 'CNY', auto({ USD: '0.25', SGD: '0.2' }), [])
    expect(missing).toEqual([])
    // cash 10,000;bank_card 4,000;alipay 2,500 —— 折算后各自独立。
    expect(totals.get('cash')).toBeCloseTo(10_000)
    expect(totals.get('bank_card')).toBeCloseTo(4_000)
    expect(totals.get('alipay')).toBeCloseTo(2_500)
    // 旧 bug 的裸加 = 11,500;任何类型都不该出现这个值。
    for (const v of totals.values()) expect(v).not.toBe(11_500)
  })

  it('缺失汇率的整币种剔除并回报 missing,绝不按 1 折入', () => {
    const rows = [
      acc({ account_type: 'cash', currency: 'CNY', balance: 10_000 }),
      acc({ account_type: 'cash', currency: 'SGD', balance: 500 })
    ]
    const { totals, missing } = convertTypeTotalsToBase(rows, 'CNY', auto({ USD: '0.25' }), [])
    expect(missing).toEqual(['SGD'])
    expect(totals.get('cash')).toBe(10_000) // 不是 10,500
  })

  it('同类型跨币种合并;负债类型带符号保留(欠款为负)', () => {
    const rows = [
      acc({ account_type: 'cash', currency: 'CNY', balance: 1_000 }),
      acc({ account_type: 'cash', currency: 'USD', balance: 100 }), // ×4 = 400
      acc({ account_type: 'credit_card', currency: 'USD', balance: -300 }) // ×4 = -1,200
    ]
    const { totals, missing } = convertTypeTotalsToBase(rows, 'CNY', auto({ USD: '0.25' }), [])
    expect(missing).toEqual([])
    expect(totals.get('cash')).toBeCloseTo(1_400)
    expect(totals.get('credit_card')).toBeCloseTo(-1_200)
  })

  it('单币种折算到自己:率恒 1,余额原样(含 balance→initial_balance 回退)', () => {
    const rows = [
      acc({ account_type: 'cash', currency: 'usd', balance: null, initial_balance: 77 }),
      acc({ account_type: 'bank_card', currency: 'USD', balance: 12 })
    ]
    const { totals, missing } = convertTypeTotalsToBase(rows, 'USD', null, [])
    expect(missing).toEqual([])
    expect(totals.get('cash')).toBe(77)
    expect(totals.get('bank_card')).toBe(12)
  })

  it('空账户列表:空 totals,missing 为空', () => {
    const { totals, missing } = convertTypeTotalsToBase([], 'CNY', auto({ USD: '0.25' }), [])
    expect(totals.size).toBe(0)
    expect(missing).toEqual([])
  })
})

describe('credit-card state and positive asset composition', () => {
  it('credit-card group debt does not offset another card overpayment', () => {
    const group = computeTypeGroups([
      acc({ name: 'Debt', account_type: 'credit_card', currency: 'CNY', balance: -1000 }),
      acc({ name: 'Overpayment', account_type: 'credit_card', currency: 'CNY', balance: 200 }),
    ], (key) => key)[0]
    expect(group.subtotals).toEqual([{ currency: 'CNY', value: -1000 }])
    expect(group.positiveAssetTotal).toBe(200)
  })
  it('a negative asset with missing exchange rate is explicitly reported', () => {
    const result = convertPositiveAssetTotalsToBase([
      acc({ account_type: 'bank_card', currency: 'CNY', balance: 100 }),
      acc({ account_type: 'bank_card', currency: 'USD', balance: -20 }),
    ], 'CNY', null, [])
    expect(result.missing).toEqual(['USD'])
    expect(result.totals.get('bank_card')).toBe(100)
  })
  it('debt, overpayment, unknown and over-limit amounts share one rule', () => {
    expect(creditCardAmounts(-1000, 20000)).toEqual({ debt: 1000, overpayment: 0, estimatedAvailable: 19000 })
    expect(creditCardAmounts(200, 20000).estimatedAvailable).toBe(20200)
    expect(creditCardAmounts(-21000, 20000).estimatedAvailable).toBe(0)
    expect(creditCardAmounts(200).estimatedAvailable).toBeNull()
  })
  it('positive positions are not netted within a type or made positive using abs', () => {
    const result = convertPositiveAssetTotalsToBase([
      acc({ name: 'A', account_type: 'bank_card', currency: 'CNY', balance: 8000 }),
      acc({ name: 'B', account_type: 'bank_card', currency: 'CNY', balance: -200 }),
      acc({ name: 'C', account_type: 'credit_card', currency: 'CNY', balance: 200 }),
      acc({ name: 'D', account_type: 'credit_card', currency: 'CNY', balance: -1000 }),
    ], 'CNY', null, [])
    expect(result.totals.get('bank_card')).toBe(8000)
    expect(result.totals.get('credit_card_overpayment')).toBe(200)
    expect(result.negativeAssets).toBe(-200)
  })
})

describe('exclude_from_total — 账户不计入总资产(BeeCount #651)', () => {
  it('净资产/资产/负债与 donut 折算都跳过不计入账户，且不误报被排除币种缺失汇率', () => {
    const rows = [
      acc({ account_type: 'cash', currency: 'CNY', balance: 1000 }),
      acc({ account_type: 'bank_card', currency: 'CNY', balance: 5000, exclude_from_total: true }),
      acc({ account_type: 'loan', currency: 'CNY', balance: -3000, exclude_from_total: true }),
      acc({ account_type: 'deposit', currency: 'USD', balance: 2000, exclude_from_total: true }),
    ]
    expect(isCountedInTotal(rows[0])).toBe(true)
    expect(isCountedInTotal(rows[1])).toBe(false)
    expect(computeCurrencySummary(rows)).toEqual({ assetTotal: 1000, liabilityTotal: 0, netWorth: 1000 })
    const { totals, missing } = convertTypeTotalsToBase(rows, 'CNY', null, [])
    expect([...totals.keys()]).toEqual(['cash'])
    expect(missing).toEqual([])
    const pos = convertPositiveAssetTotalsToBase(rows, 'CNY', null, [])
    expect([...pos.totals.keys()]).toEqual(['cash'])
    expect(pos.missing).toEqual([])
  })

  it('computeTypeGroups 保留不计入账户在 rows 中以便列表展示，但小计跳过不计入金额', () => {
    const groups = computeTypeGroups(
      [
        acc({ name: 'A Cash', account_type: 'cash', currency: 'CNY', balance: 1000 }),
        acc({ name: 'B Cash', account_type: 'cash', currency: 'CNY', balance: 5000, exclude_from_total: true }),
      ],
      (key) => key,
    )
    expect(groups).toHaveLength(1)
    expect(groups[0].rows).toHaveLength(2)
    expect(groups[0].subtotals).toEqual([{ currency: 'CNY', value: 1000 }])
    expect(groups[0].positiveAssetTotal).toBe(1000)
  })
})

describe('unified accounts overhaul — 4 分组 × 14 类型 & 负债溢缴对称', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('4 大分组共 14 种账户类型，包含 deposit 与 receivable 的图标与品牌色', () => {
    expect(ACCOUNT_TYPE_GROUPS.map((g) => g.id)).toEqual([
      'daily',
      'liability',
      'investment',
      'fixed_receivable',
    ])
    expect(ACCOUNT_ORDER).toHaveLength(14)
    expect(ACCOUNT_ORDER).toContain('deposit')
    expect(ACCOUNT_ORDER).toContain('receivable')
    expect(ACCOUNT_TYPE_COLORS.deposit).toBe('#0EA5E9')
    expect(ACCOUNT_TYPE_COLORS.receivable).toBe('#009688')
    expect(ACCOUNT_TYPE_ICON_URL.deposit).toBe('/icons/account/deposit.svg')
    expect(ACCOUNT_TYPE_ICON_URL.receivable).toBe('/icons/account/receivable.svg')

    const groups = computeTypeGroups(
      [
        acc({ name: '一年定存', account_type: 'deposit', currency: 'CNY', balance: 50000 }),
        acc({ name: '借给小明', account_type: 'receivable', currency: 'CNY', balance: 2000 }),
      ],
      (k) => k,
    )
    expect(groups.map((g) => g.type)).toEqual(['deposit', 'receivable'])
    expect(groups[0].color).toBe('#0EA5E9')
    expect(groups[0].isLiability).toBe(false)
    expect(groups[1].color).toBe('#009688')
    expect(groups[1].isLiability).toBe(false)
  })

  it('贷款正余额溢缴与信用卡对称：计入正资产，绝不冲抵其他负债，且在资产构成中保留', () => {
    const rows = [
      acc({ name: '房贷', account_type: 'loan', currency: 'CNY', balance: -200_000 }),
      acc({ name: '超额还本车贷', account_type: 'loan', currency: 'CNY', balance: 5_000 }),
      acc({ name: '招行信用卡', account_type: 'credit_card', currency: 'CNY', balance: -10_000 }),
      acc({ name: '中信溢缴卡', account_type: 'credit_card', currency: 'CNY', balance: 1_500 }),
    ]
    const summary = computeCurrencySummary(rows)
    expect(summary.assetTotal).toBe(6_500)
    expect(summary.liabilityTotal).toBe(-210_000)
    expect(summary.netWorth).toBe(-203_500)

    const pos = convertPositiveAssetTotalsToBase(rows, 'CNY', null, [])
    expect(pos.totals.get('loan_overpayment')).toBe(5_000)
    expect(pos.totals.get('credit_card_overpayment')).toBe(1_500)
    expect(pos.totals.has('loan')).toBe(false)

    const loanGroup = computeTypeGroups(rows, (k) => k).find((g) => g.type === 'loan')!
    expect(loanGroup.subtotals).toEqual([{ currency: 'CNY', value: -200_000 }])
    expect(loanGroup.positiveAssetTotal).toBe(5_000)
  })

  it('非日常账户默认平账排除统计与预算，日常/信用卡保持 false（兼容 #502）', () => {
    for (const ty of ['investment', 'deposit', 'social_fund', 'insurance', 'real_estate', 'vehicle', 'receivable', 'loan']) {
      expect(DEFAULT_EXCLUDE_ADJUSTMENT_TYPES.has(ty)).toBe(true)
    }
    for (const ty of ['cash', 'bank_card', 'alipay', 'wechat', 'other', 'credit_card']) {
      expect(DEFAULT_EXCLUDE_ADJUSTMENT_TYPES.has(ty)).toBe(false)
    }
  })

  it('AccountsPanel 渲染 4 分组、deposit/receivable/loan 卡片、tx_count、不计入角标与统一修改余额入口', () => {
    vi.stubGlobal('window', { localStorage: { getItem: () => 'zh-CN' } })
    const rows: WorkspaceAccount[] = [
      {
        id: 'acc-cash',
        name: '零钱包',
        account_type: 'cash',
        currency: 'CNY',
        initial_balance: 500,
        balance: 500,
        tx_count: 3,
        last_change_id: 1,
        ledger_id: null,
        ledger_name: null,
        created_by_user_id: null,
        created_by_email: null,
      },
      {
        id: 'acc-deposit',
        name: '三年定存',
        account_type: 'deposit',
        currency: 'CNY',
        initial_balance: 100_000,
        balance: 103_200,
        tx_count: 2,
        exclude_from_total: true,
        last_change_id: 1,
        ledger_id: null,
        ledger_name: null,
        created_by_user_id: null,
        created_by_email: null,
      },
      {
        id: 'acc-receivable',
        name: '报销应收',
        account_type: 'receivable',
        currency: 'CNY',
        initial_balance: 1200,
        balance: 1200,
        tx_count: 1,
        last_change_id: 1,
        ledger_id: null,
        ledger_name: null,
        created_by_user_id: null,
        created_by_email: null,
      },
      {
        id: 'acc-loan',
        name: '公积金房贷',
        account_type: 'loan',
        currency: 'CNY',
        initial_balance: -500_000,
        balance: -482_000,
        tx_count: 12,
        last_change_id: 1,
        ledger_id: null,
        ledger_name: null,
        created_by_user_id: null,
        created_by_email: null,
      },
    ]
    const noop = () => undefined
    const html = renderToStaticMarkup(
      createElement(
        LocaleProvider,
        { dictionaries },
        createElement(AccountsPanel, {
          form: accountDefaults(),
          rows,
          canManage: true,
          hideCurrencyCards: true,
          onFormChange: noop,
          onSave: async () => true,
          onReset: noop,
          onEdit: noop,
          onAdjustBalance: noop,
        }),
      ),
    )
    expect(html).toContain('日常资金')
    expect(html).toContain('信用与负债')
    expect(html).toContain('投资与储蓄')
    expect(html).toContain('固定与应收')
    expect(html).toContain('定期存款')
    expect(html).toContain('应收款')
    expect(html).toContain('不计入')
    expect(html).toContain('12 笔')
    // 全部 4 张卡片均暴露「修改余额」按钮（含 deposit / receivable / loan）
    expect((html.match(/修改余额/g) || []).length).toBe(4)
  })

  it('HomeTopAccounts 放开全账户类型并过滤隐藏与不计入账户；OverviewHero 跳过不计入账户', () => {
    vi.stubGlobal('window', { localStorage: { getItem: () => 'zh-CN' } })
    const accounts: WorkspaceAccount[] = [
      {
        id: 'a-inv',
        name: '沪深300基金',
        account_type: 'investment',
        currency: 'CNY',
        initial_balance: 0,
        balance: 20_000,
        tx_count: 8,
        last_change_id: 1,
        ledger_id: null,
        ledger_name: null,
        created_by_user_id: null,
        created_by_email: null,
      },
      {
        id: 'a-dep',
        name: '大额存单',
        account_type: 'deposit',
        currency: 'CNY',
        initial_balance: 50_000,
        balance: 50_000,
        tx_count: 4,
        exclude_from_total: true,
        last_change_id: 1,
        ledger_id: null,
        ledger_name: null,
        created_by_user_id: null,
        created_by_email: null,
      },
      {
        id: 'a-hid',
        name: '旧卡',
        account_type: 'bank_card',
        currency: 'CNY',
        initial_balance: 100,
        balance: 100,
        tx_count: 99,
        hidden: true,
        last_change_id: 1,
        ledger_id: null,
        ledger_name: null,
        created_by_user_id: null,
        created_by_email: null,
      },
    ]

    const topHtml = renderToStaticMarkup(
      createElement(
        LocaleProvider,
        { dictionaries },
        createElement(HomeTopAccounts, { accounts, currency: 'CNY' }),
      ),
    )
    expect(topHtml).toContain('沪深300基金')
    expect(topHtml).not.toContain('大额存单')
    expect(topHtml).not.toContain('旧卡')

    const heroHtml = renderToStaticMarkup(
      createElement(
        LocaleProvider,
        { dictionaries },
        createElement(OverviewHero, { ledgers: [], accounts }),
      ),
    )
    // 20,000 + 100(hidden 仍计入净资产) = 20,100.00，不包含 exclude_from_total 的 50,000
    expect(heroHtml).toContain('20,100.00')
    expect(heroHtml).not.toContain('70,100.00')
  })
})
