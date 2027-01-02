import {
  LOCALE_STORAGE_KEY,
  LocaleProvider,
  useT,
  detectBrowserLocale,
  initialLocale,
  normalizeLocale,
  persistLocale
} from '@beecount/ui'
import { ApiError } from '@beecount/api-client'
import { formatBalanceCompact } from '@beecount/web-features'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { dictionaries } from './i18n'

import en from './i18n/en'
import zhCN from './i18n/zh-CN'
import zhTW from './i18n/zh-TW'
import it_ from './i18n/it'
import { localizeError } from './i18n/errors'
import {
  formatAmountCny,
  formatCompactTick,
  formatIsoDateTime,
  formatIsoDateTimeLocal,
} from './i18n/format'

describe('i18n locale runtime', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('normalizes locale values', () => {
    expect(normalizeLocale('zh-HK')).toBe('zh-TW')
    expect(normalizeLocale('zh-CN')).toBe('zh-CN')
    expect(normalizeLocale('en-US')).toBe('en')
    expect(normalizeLocale('it-IT')).toBe('it')
    expect(normalizeLocale('it')).toBe('it')
  })

  it('detects browser locale and persists to localStorage', () => {
    const store = new Map<string, string>()
    vi.stubGlobal('navigator', {
      language: 'zh-HK',
      languages: ['zh-HK', 'en-US']
    })
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => {
          store.set(key, value)
        }
      }
    })

    expect(detectBrowserLocale()).toBe('zh-TW')
    expect(initialLocale()).toBe('zh-TW')

    persistLocale('en')
    expect(store.get(LOCALE_STORAGE_KEY)).toBe('en')
    expect(initialLocale()).toBe('en')
  })
})

describe('i18n error mapping and formatting', () => {
  const t = (key: string) => key

  it('maps known API error codes to localized keys', () => {
    const err = new ApiError('invalid', {
      status: 401,
      code: 'AUTH_INVALID_CREDENTIALS'
    })
    expect(localizeError(err, t)).toBe('error.AUTH_INVALID_CREDENTIALS')
  })

  it('explains why the server refused to delete the last ledger', () => {
    const err = new ApiError('conflict', { status: 409, code: 'LAST_LEDGER' })
    expect(localizeError(err, t)).toBe('error.LAST_LEDGER')
    for (const locale of [zhCN, zhTW, en]) expect(locale['error.LAST_LEDGER']).toBeTruthy()
  })

  it('maps write conflict with params', () => {
    const err = new ApiError('write conflict', {
      status: 409,
      code: 'WRITE_CONFLICT',
      latestChangeId: 21,
      latestServerTimestamp: '2026-02-25T10:00:00Z'
    })
    expect(localizeError(err, t)).toContain('error.WRITE_CONFLICT')
  })

  it('formats amount and datetime in fixed mode', () => {
    expect(formatAmountCny(12.5)).toBe('CNY 12.50')
    expect(formatIsoDateTime('2026-02-25T10:20:30Z')).toBe('2026-02-25 10:20:30')
  })

  it('formats RAG build timestamps in the selected local timezone', () => {
    expect(formatIsoDateTimeLocal('2026-09-03T12:56:13Z', 'Asia/Shanghai')).toBe(
      '2026-09-03 20:56:13'
    )
  })
})

/**
 * 紧凑金额单位跟随 UI 语言:中文「万 / 萬」、英文「k / M」。
 * 锁住 bug —— 英文界面下的 CNY 金额曾仍显示「247.25万」,应为「2.47M」。
 */
describe('compact amount locale unit', () => {
  it('formatBalanceCompact uses 万 for chinese', () => {
    expect(formatBalanceCompact(50000, 'CNY', { chinese: true })).toBe('¥5万')
    expect(formatBalanceCompact(2472500, 'CNY', { chinese: true })).toBe('¥247.25万')
    // < 1 万保留两位
    expect(formatBalanceCompact(980, 'CNY', { chinese: true })).toBe('¥980.00')
  })

  it('formatBalanceCompact honors traditional 萬 via wanUnit', () => {
    expect(formatBalanceCompact(2472500, 'CNY', { chinese: true, wanUnit: '萬' })).toBe('¥247.25萬')
    expect(formatBalanceCompact(50000, 'CNY', { chinese: true, wanUnit: '萬' })).toBe('¥5萬')
  })

  it('formatBalanceCompact uses k / M for english (even CNY)', () => {
    expect(formatBalanceCompact(50000, 'CNY', { chinese: false })).toBe('¥50k')
    expect(formatBalanceCompact(2472500, 'CNY', { chinese: false })).toBe('¥2.47M')
    expect(formatBalanceCompact(980, 'CNY', { chinese: false })).toBe('¥980.00')
    // currencyCode 传 null 不带符号
    expect(formatBalanceCompact(50000, null, { chinese: false })).toBe('50k')
  })

  it('formatCompactTick abbreviates by locale, keeps small values integer', () => {
    // 英文:÷1000 标 k(修复旧的「÷10000 却标 k」=> 10 倍偏小 bug)
    expect(formatCompactTick(50000, { chinese: false })).toBe('50.0k')
    expect(formatCompactTick(2_000_000, { chinese: false })).toBe('2.0M')
    expect(formatCompactTick(500, { chinese: false })).toBe('500')
    // 中文:÷10000 标万/萬(单位由调用方传入)
    expect(formatCompactTick(50000, { chinese: true, wanUnit: '万' })).toBe('5.0万')
    expect(formatCompactTick(50000, { chinese: true, wanUnit: '萬' })).toBe('5.0萬')
    expect(formatCompactTick(5000, { chinese: true, wanUnit: '万' })).toBe('5000')
  })
})

/**
 * 校验中英文 keys 对齐 —— 之前出现过 zh-CN 加了新文案 / en 漏了的情况,
 * 跑到对应 locale 时 t() 直接返回 key 字符串(像 `nav.calendar`)露馅。
 *
 * 这里把 en 当作 source of truth(`TranslationKey = keyof typeof en`),
 * 繁体中文按维护偏好允许暂缺翻译，验证真实 LocaleProvider 的英文回退。
 *
 * 同步原则:
 *   - 加新 key 必须中英文都加；繁体中文、意大利语仅按明确请求更新(缺 key 回退英文)
 *   - 删 key 也必须三处一起删
 *   - 复数 / 占位符模板格式可以不同,但 key 必须存在
 */
describe('i18n parity', () => {
  const enKeys = new Set(Object.keys(en))
  const zhCNKeys = new Set(Object.keys(zhCN))
  const zhTWKeys = new Set(Object.keys(zhTW))
  const itKeys = new Set(Object.keys(it_))

  const diff = (a: Set<string>, b: Set<string>) =>
    [...a].filter((k) => !b.has(k)).sort()

  const cases = [
    { name: 'zh-CN', keys: zhCNKeys },
    { name: 'zh-TW', keys: zhTWKeys },
    { name: 'it', keys: itKeys },
  ] as const

  for (const { name, keys } of cases) {
    it(`${name} 包含 en 全部 key 或使用英文回退`, () => {
      const missing = diff(enKeys, keys)
      if (name === 'zh-TW' || name === 'it') {
        vi.stubGlobal('window', { localStorage: { getItem: () => name } })
        try {
          function Probe() {
            const t = useT()
            return createElement('span', null, JSON.stringify(missing.map((key) => t(key))))
          }
          const actual = renderToStaticMarkup(createElement(LocaleProvider, {
            dictionaries, children: createElement(Probe),
          }))
          const expected = renderToStaticMarkup(createElement('span', null,
            JSON.stringify(missing.map((key) => en[key as keyof typeof en])),
          ))
          expect(actual).toBe(expected)
        } finally {
          vi.unstubAllGlobals()
        }
        return
      }
      expect(
        missing,
        `${name} 缺以下 ${missing.length} 个 key(en 有但 ${name} 没):\n  ${missing.join(
          '\n  '
        )}`,
      ).toEqual([])
    })

    it(`${name} 不含 en 没有的多余 key`, () => {
      const extra = diff(keys, enKeys)
      expect(
        extra,
        `${name} 有 ${extra.length} 个 en 没有的多余 key(可能 typo / 漏删):\n  ${extra.join(
          '\n  '
        )}`,
      ).toEqual([])
    })
  }

  it('it 的占位符与 en 一致', () => {
    const placeholders = (v: string) => (v.match(/\{\w+\}/g) ?? []).sort().join(',')
    const mismatched = Object.entries(it_)
      .filter(([k, v]) => k in en && placeholders(v) !== placeholders(en[k as keyof typeof en]))
      .map(([k]) => k)
    expect(mismatched, `it 占位符不一致:\n  ${mismatched.join('\n  ')}`).toEqual([])
  })

  it('每个 locale 的所有值都是非空字符串', () => {
    for (const [name, dict] of Object.entries({ en, 'zh-CN': zhCN, 'zh-TW': zhTW, it: it_ })) {
      const blanks = Object.entries(dict).filter(
        ([, value]) => typeof value !== 'string' || value.trim() === '',
      )
      expect(
        blanks.map(([k]) => k),
        `${name} 有空值 / 非字符串值:\n  ${blanks.map(([k]) => k).join('\n  ')}`,
      ).toEqual([])
    }
  })
})
