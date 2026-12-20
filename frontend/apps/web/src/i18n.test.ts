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
 *   - 加新 key 必须中英文都加；繁体中文仅按明确请求更新
 *   - 删 key 也必须三处一起删
 *   - 复数 / 占位符模板格式可以不同,但 key 必须存在
 */
describe('i18n parity', () => {
  const enKeys = new Set(Object.keys(en))
  const zhCNKeys = new Set(Object.keys(zhCN))
  const zhTWKeys = new Set(Object.keys(zhTW))

  const diff = (a: Set<string>, b: Set<string>) =>
    [...a].filter((k) => !b.has(k)).sort()

  const cases = [
    { name: 'zh-CN', keys: zhCNKeys },
    { name: 'zh-TW', keys: zhTWKeys },
  ] as const

  for (const { name, keys } of cases) {
    it(`${name} 包含 en 全部 key 或使用英文回退`, () => {
      const missing = diff(enKeys, keys)
      if (name === 'zh-TW') {
        vi.stubGlobal('window', { localStorage: { getItem: () => 'zh-TW' } })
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

  it('每个 locale 的所有值都是非空字符串', () => {
    for (const [name, dict] of Object.entries({ en, 'zh-CN': zhCN, 'zh-TW': zhTW })) {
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

/**
 * 422 不再只提示「操作失败,请稍后重试。」:说出服务端给的具体原因。分类名上限
 * 两条路径(新建 422、改名 400)都要落到同一句看得懂的话上。
 */
describe('i18n 422 与分类名上限的失败提示', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const t = (key: string, params?: Record<string, string | number>) =>
    params ? `${key}${JSON.stringify(params)}` : key
  const item = (type: string, msg: string, ctx?: Record<string, unknown>) => [
    { type, loc: ['body', 'name'], msg, ctx }
  ]
  const rejected = (options: ConstructorParameters<typeof ApiError>[1]) =>
    localizeError(new ApiError('server message', options), t)

  it('422 with a known reason type shows the localized reason using the server limit', () => {
    expect(
      rejected({
        status: 422,
        code: 'VALIDATION_ERROR',
        validation: item('category_name_too_long', 'category name must be at most 20 characters', {
          max_length: 20
        })
      })
    ).toBe('categories.error.nameTooLong{"max":20}')
    // 服务端没带 ctx 时退回本地常量。
    expect(
      rejected({
        status: 422,
        code: 'VALIDATION_ERROR',
        validation: item('category_name_too_long', 'category name must be at most 20 characters')
      })
    ).toBe('categories.error.nameTooLong{"max":20}')
  })

  it('422 with any other reason shows what the server said instead of a retry hint', () => {
    expect(
      rejected({
        status: 422,
        code: 'VALIDATION_ERROR',
        validation: item('string_too_long', 'String should have at most 255 characters', {
          max_length: 255
        })
      })
    ).toBe('error.VALIDATION_ERROR{"reason":"name: String should have at most 255 characters"}')
    // pydantic 给普通 ValueError 加的固定前缀去掉;没有字段名就只留原因。
    expect(
      rejected({
        status: 422,
        code: 'VALIDATION_ERROR',
        validation: [{ type: 'value_error', loc: ['body'], msg: 'Value error, bad input' }]
      })
    ).toBe('error.VALIDATION_ERROR{"reason":"bad input"}')
  })

  it('422 without details and every other failure keep their previous message', () => {
    expect(rejected({ status: 422, code: 'VALIDATION_ERROR' })).toBe('error.default')
    expect(rejected({ status: 400, code: 'WRITE_VALIDATION_FAILED' })).toBe(
      'error.WRITE_VALIDATION_FAILED'
    )
    expect(rejected({ status: 500, code: 'INTERNAL_ERROR' })).toBe('error.INTERNAL_ERROR')
    expect(rejected({ status: 409, code: 'WRITE_CONFLICT', latestChangeId: 7 })).toContain(
      'error.WRITE_CONFLICT'
    )
  })

  it('a rejected rename (400, its own code) reads the same as a rejected create', () => {
    expect(rejected({ status: 400, code: 'CATEGORY_NAME_TOO_LONG' })).toBe(
      'categories.error.nameTooLong{"max":20}'
    )
  })

  it('renders the localized sentences through the real dictionaries', () => {
    const expected: Record<string, string> = {
      'zh-CN':
        '分类名称最多 20 个字。|分类名称最多 20 个字。|提交的内容未通过校验：name: String should have at most 255 characters',
      'zh-TW':
        '分類名稱最多 20 個字。|分類名稱最多 20 個字。|提交的內容未通過驗證：name: String should have at most 255 characters',
      en: [
        'Category name can be at most 20 characters.',
        'Category name can be at most 20 characters.',
        'Submitted values failed validation: name: String should have at most 255 characters'
      ].join('|')
    }
    function Probe() {
      const translate = useT()
      const say = (options: ConstructorParameters<typeof ApiError>[1]) =>
        localizeError(new ApiError('server message', options), translate)
      return createElement(
        'span',
        null,
        [
          say({
            status: 422,
            code: 'VALIDATION_ERROR',
            validation: item(
              'category_name_too_long',
              'category name must be at most 20 characters',
              { max_length: 20 }
            )
          }),
          say({ status: 400, code: 'CATEGORY_NAME_TOO_LONG' }),
          say({
            status: 422,
            code: 'VALIDATION_ERROR',
            validation: item('string_too_long', 'String should have at most 255 characters')
          })
        ].join('|')
      )
    }
    for (const [locale, text] of Object.entries(expected)) {
      vi.stubGlobal('window', { localStorage: { getItem: () => locale } })
      expect(
        renderToStaticMarkup(
          createElement(LocaleProvider, { dictionaries, children: createElement(Probe) })
        )
      ).toBe(`<span>${text}</span>`)
    }
  })
})
