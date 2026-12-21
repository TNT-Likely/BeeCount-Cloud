import { describe, expect, it } from 'vitest'

import { CURRENCY_CODES, currencyDisplayName, formatCurrencyLabel } from '@beecount/web-features'

describe('currencies', () => {
  it('CURRENCY_CODES 覆盖全部 + 含 issue#273 请求的 KES/XAF/XOF 及 #95 MOP', () => {
    expect(CURRENCY_CODES.length).toBe(151)
    expect(CURRENCY_CODES).toEqual(
      expect.arrayContaining(['KES', 'XAF', 'XOF', 'MOP', 'CNY', 'USD', 'EUR', 'JPY']),
    )
  })

  it('code 无重复', () => {
    expect(new Set(CURRENCY_CODES).size).toBe(CURRENCY_CODES.length)
  })

  it('currencyDisplayName 用 Intl 本地化,大小写不敏感,未知 code 回退自身', () => {
    expect(currencyDisplayName('USD', 'en')).toBe('US Dollar')
    expect(currencyDisplayName('KES', 'en')).toBe('Kenyan Shilling')
    expect(currencyDisplayName('MOP', 'en')).toBe('Macanese Pataca')
    expect(currencyDisplayName('usd', 'en')).toBe('US Dollar')
    expect(currencyDisplayName('ZZZ', 'en')).toBe('ZZZ')
  })

  it('中文 locale 返回本地化名', () => {
    expect(currencyDisplayName('USD', 'zh-CN')).toBe('美元')
    expect(currencyDisplayName('MOP', 'zh-CN')).not.toBe('MOP')
    expect(currencyDisplayName('MOP', 'zh-TW')).not.toBe('MOP')
  })

  it('formatCurrencyLabel 优先 i18n、缺失走 Intl 兜底、未知币种不重复显示', () => {
    expect(formatCurrencyLabel('CNY', '人民币', 'zh-CN')).toBe('人民币 (CNY)')
    expect(formatCurrencyLabel('mop', 'currency.MOP', 'en')).toBe('Macanese Pataca (MOP)')
    expect(formatCurrencyLabel('USDT', 'currency.USDT', 'zh-CN')).toBe('USDT')
    expect(formatCurrencyLabel('', '', 'zh-CN')).toBe('')
  })
})
