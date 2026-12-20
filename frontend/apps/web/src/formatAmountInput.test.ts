import { describe, expect, it } from 'vitest'

import { currencyDecimals, formatAmountInput } from '@beecount/web-features'

// issue #165:「更新账户」弹窗的「当前余额」按两位小数格式化(所有币种一致),
// 浮点尾差不得以科学计数法直出,舍入为零的负值不得带负号。
describe('formatAmountInput (issue #165)', () => {
  it('浮点尾差按两位小数格式化,不出科学计数法', () => {
    // 数值取自 repro-165 实测的 API 返回尾差
    expect(formatAmountInput(1.0913936421275139e-11, 'CNY')).toBe('0.00')
    expect(formatAmountInput(-7.275957614183426e-12, 'CNY')).toBe('0.00')
    expect(formatAmountInput(-4.547473508864641e-12, 'CNY')).toBe('0.00')
  })

  it('负零 / 负尾差舍入到零后归一为无符号零', () => {
    expect(formatAmountInput(-0, 'CNY')).toBe('0.00')
    expect(formatAmountInput(-0.001, 'CNY')).toBe('0.00')
  })

  it('非零金额定长两位(信用卡取 abs 后的值同样适用)', () => {
    expect(formatAmountInput(1234.5, 'CNY')).toBe('1234.50')
    expect(formatAmountInput(-98.76, 'CNY')).toBe('-98.76')
  })

  it('所有币种统一两位小数:currencyDecimals 对任意币种返回 2', () => {
    expect(currencyDecimals('JPY')).toBe(2)
    expect(currencyDecimals('KRW')).toBe(2)
    expect(currencyDecimals('CNY')).toBe(2)
    expect(currencyDecimals(undefined)).toBe(2)
    expect(currencyDecimals('')).toBe(2)
  })

  it('零小数位币种(JPY / KRW)的小数金额不被改成整数', () => {
    // 与 App format_money / Web toLocaleString(2) 的现行展示一致:100.50 日元原值保留
    expect(formatAmountInput(100.5, 'JPY')).toBe('100.50')
    expect(formatAmountInput(1000.4, 'KRW')).toBe('1000.40')
    expect(Number(formatAmountInput(100.5, 'JPY'))).toBe(100.5)
  })

  it('null / undefined / 非有限值返回空串,交给 placeholder 与必填校验', () => {
    expect(formatAmountInput(null, 'CNY')).toBe('')
    expect(formatAmountInput(undefined, 'CNY')).toBe('')
    expect(formatAmountInput(Number.NaN, 'CNY')).toBe('')
    expect(formatAmountInput(Number.POSITIVE_INFINITY, 'CNY')).toBe('')
  })

  it('输出可被 Number() 解析 —— onSave 的 Number(form.initial_balance) 校验不破坏', () => {
    expect(Number.isFinite(Number(formatAmountInput(-7.275957614183426e-12, 'CNY')))).toBe(true)
    expect(Number(formatAmountInput(1234.5, 'CNY'))).toBe(1234.5)
  })
})
