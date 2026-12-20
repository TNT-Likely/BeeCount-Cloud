import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ReadTransaction } from '@beecount/api-client'
import { LocaleProvider } from '@beecount/ui'
import {
  TRANSACTION_TIME_MIN_LOCAL,
  TransactionList,
  datetimeLocalToIso,
  formatTransactionTime,
  isAfterDatetimeLocal,
  isoToDatetimeLocal,
} from '@beecount/web-features'
import { fromLocalInput } from './components/cmdk-ai/TxDraftList'
import { showTransactionTimeOf } from './hooks/useShowTransactionTime'
import { dictionaries } from './i18n'

// #166:交易时间的输入 / 回显 / 展示都到秒,列表行跟随「显示交易时间」偏好。
// 所有断言都针对固定时区,不依赖跑测试的机器时区。

const originalTz = process.env.TZ

beforeAll(() => {
  process.env.TZ = 'Asia/Shanghai'
})

afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ
  else process.env.TZ = originalTz
})

describe('isoToDatetimeLocal:时间控件回显到秒', () => {
  it('UTC ISO → 本地 YYYY-MM-DDTHH:mm:ss', () => {
    expect(isoToDatetimeLocal('2026-12-18T06:35:27.000Z')).toBe('2026-12-18T14:35:27')
    expect(isoToDatetimeLocal('2026-12-18T06:35:27Z')).toBe('2026-12-18T14:35:27')
    // 整分交易:秒段显示 00,不隐藏
    expect(isoToDatetimeLocal('2026-01-01T00:00:00.000Z')).toBe('2026-01-01T08:00:00')
  })

  it('按浏览器本地时区换算,不固定 +8', () => {
    process.env.TZ = 'America/New_York'
    expect(isoToDatetimeLocal('2026-12-18T06:35:27.000Z')).toBe('2026-12-18T01:35:27')
    process.env.TZ = 'Asia/Shanghai'
  })

  it('年份补足 4 位:键入年份途中的 0002 也是合法控件值,往返一致、不会被清空', () => {
    for (const iso of ['0002-12-20T00:05:39.000Z', '0199-06-07T12:00:00.000Z']) {
      const local = isoToDatetimeLocal(iso)
      expect(local).toMatch(/^0\d{3}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/)
      expect(datetimeLocalToIso(local, 'fallback')).toBe(iso)
    }
  })

  it('空值 / 非法值 → 空串', () => {
    expect(isoToDatetimeLocal('')).toBe('')
    expect(isoToDatetimeLocal('not-a-date')).toBe('')
  })
})

describe('datetimeLocalToIso:时间控件提交到秒', () => {
  it('带秒的本地串 → UTC ISO,秒原样带出', () => {
    expect(datetimeLocalToIso('2026-12-18T14:35:27', 'fallback')).toBe('2026-12-18T06:35:27.000Z')
  })

  it('按浏览器本地时区解析', () => {
    process.env.TZ = 'America/New_York'
    expect(datetimeLocalToIso('2026-12-18T14:35:27', 'fallback')).toBe('2026-12-18T19:35:27.000Z')
    process.env.TZ = 'Asia/Shanghai'
  })

  it.each([
    '2026-12-18T06:35:27.000Z', // 来自 App 的带秒交易
    '2026-12-18T06:35:59.000Z', // 59 秒不进位
    '2026-12-18T06:00:00.000Z', // 整分
    '2026-12-31T16:05:09.000Z', // 本地跨年(UTC 12-31 → 本地 01-01)
  ])('往返保秒:%s', (iso) => {
    const roundTrip = datetimeLocalToIso(isoToDatetimeLocal(iso), 'fallback')
    expect(roundTrip).toBe(iso)
  })

  it('空值 → fallback,非法值 → fallback', () => {
    expect(datetimeLocalToIso('', 'keep-me')).toBe('keep-me')
    expect(datetimeLocalToIso('not-a-date', 'keep-me')).toBe('keep-me')
  })

  it('控件没吐秒段时按 00 秒解析(不是从别处借秒)', () => {
    expect(datetimeLocalToIso('2026-12-18T14:35', 'fallback')).toBe('2026-12-18T06:35:00.000Z')
  })
})

describe('isAfterDatetimeLocal:未来时间 clamp 的判定', () => {
  const max = '2026-12-18T14:35:27'

  it('可选下限与 App 转盘 minYear 一致,是控件能直接用的本地字符串', () => {
    expect(TRANSACTION_TIME_MIN_LOCAL).toBe('2000-01-01T00:00:00')
    expect(isAfterDatetimeLocal(TRANSACTION_TIME_MIN_LOCAL, max)).toBe(false)
  })

  it('键入年份途中的进行中值(0002 / 0202)不算未来,不会被 clamp 误伤', () => {
    expect(isAfterDatetimeLocal('0002-12-20T08:05:39', max)).toBe(false)
    expect(isAfterDatetimeLocal('0202-12-20T08:05:39', max)).toBe(false)
    expect(isAfterDatetimeLocal('2027-12-20T08:05:39', max)).toBe(true)
  })

  it('晚于上限 → true;等于 / 早于 → false', () => {
    expect(isAfterDatetimeLocal('2026-12-18T14:35:28', max)).toBe(true)
    expect(isAfterDatetimeLocal('2026-12-18T14:36:00', max)).toBe(true)
    expect(isAfterDatetimeLocal('2026-12-19T00:00:00', max)).toBe(true)
    expect(isAfterDatetimeLocal('2026-12-18T14:35:27', max)).toBe(false)
    expect(isAfterDatetimeLocal('2026-12-18T14:35:26', max)).toBe(false)
  })

  it('按时刻比较,不按字符串:秒段缺省与日期进位都不误判', () => {
    expect(isAfterDatetimeLocal('2026-12-18T14:35', max)).toBe(false) // 14:35:00 早于上限
    expect(isAfterDatetimeLocal('2026-12-18T14:36', max)).toBe(true)
    expect(isAfterDatetimeLocal('2026-11-30T23:59:59', '2026-12-01T00:00:00')).toBe(false)
  })

  it('空值 / 非法值 / 没有上限 → 不算未来(交给原 fallback 语义)', () => {
    expect(isAfterDatetimeLocal('', max)).toBe(false)
    expect(isAfterDatetimeLocal('not-a-date', max)).toBe(false)
    expect(isAfterDatetimeLocal('2026-12-18T14:35:28', '')).toBe(false)
    expect(isAfterDatetimeLocal('2026-12-18T14:35:28', null)).toBe(false)
    expect(isAfterDatetimeLocal('2026-12-18T14:35:28', undefined)).toBe(false)
    expect(isAfterDatetimeLocal('2026-12-18T14:35:28', 'not-a-date')).toBe(false)
  })
})

describe('AI 草稿卡片:回显与提交(回显与单笔编辑弹窗共用 isoToDatetimeLocal)', () => {
  it('带秒 ISO → 带秒本地串,fromLocalInput 提交后往返保秒', () => {
    const local = isoToDatetimeLocal('2026-12-18T06:35:41.000Z')
    expect(local).toBe('2026-12-18T14:35:41')
    expect(fromLocalInput(local)).toBe('2026-12-18T06:35:41.000Z')
  })

  it('草稿卡片没有可用的回显值时提交不会抛出(现状语义)', () => {
    expect(fromLocalInput('')).toBe('')
    expect(fromLocalInput('not-a-date')).toBe('not-a-date')
  })

  it('fromLocalInput:清空 → 空串(现状语义)', () => {
    expect(fromLocalInput('')).toBe('')
  })
})

describe('formatTransactionTime:展示精度', () => {
  it("mode 'datetime' → YYYY-MM-DD HH:mm:ss(列表行偏好开启 / 详情弹窗)", () => {
    expect(formatTransactionTime('2026-12-18T06:35:27Z', 'datetime')).toBe('2026-12-18 14:35:27')
    expect(formatTransactionTime('2026-01-01T00:00:00Z', 'datetime')).toBe('2026-01-01 08:00:00')
  })

  it("mode 'date' → 只显示 YYYY-MM-DD(列表行偏好关闭)", () => {
    expect(formatTransactionTime('2026-12-18T06:35:27Z', 'date')).toBe('2026-12-18')
  })

  it('空值 → -;非法值原样返回', () => {
    expect(formatTransactionTime(null, 'datetime')).toBe('-')
    expect(formatTransactionTime('', 'date')).toBe('-')
    expect(formatTransactionTime('not-a-date', 'datetime')).toBe('not-a-date')
  })
})

const lunch: ReadTransaction = {
  id: 'tx-lunch', tx_index: 1, tx_type: 'expense', amount: 35.27,
  happened_at: '2026-12-18T06:35:27.000Z', note: 'App 记的午餐',
  category_name: '餐饮', category_kind: 'expense', account_name: '现金',
  from_account_id: null, from_account_name: null,
  to_account_id: null, to_account_name: null,
  tags: null, tags_list: [], attachments: null,
  last_change_id: 0,
}

function renderRow(
  row: ReadTransaction,
  props: { showTransactionTime?: boolean; variant?: 'default' | 'compact' } = {}
) {
  return renderToStaticMarkup(
    createElement(LocaleProvider, {
      dictionaries,
      children: createElement(TransactionList, { items: [row], ...props }),
    })
  )
}

describe('交易列表行跟随「显示交易时间」偏好', () => {
  const withSeconds = /font-mono tabular-nums">2026-12-18 14:35:27<\/span>/
  const dateOnly = /font-mono tabular-nums">2026-12-18<\/span>/

  it.each(['default', 'compact'] as const)('%s 行:偏好关闭 → 只显示日期', (variant) => {
    const html = renderRow(lunch, { variant, showTransactionTime: false })
    expect(html).toMatch(dateOnly)
    expect(html).not.toContain('14:35')
  })

  it.each(['default', 'compact'] as const)('%s 行:偏好开启 → 显示到秒', (variant) => {
    expect(renderRow(lunch, { variant, showTransactionTime: true })).toMatch(withSeconds)
  })

  it('不传 prop 时按偏好默认值(关闭)处理', () => {
    expect(renderRow(lunch)).toMatch(dateOnly)
  })

  it('偏好从 profile 读取:默认关闭,profile 未加载时按默认值', () => {
    expect(showTransactionTimeOf(null)).toBe(false)
    expect(showTransactionTimeOf(undefined)).toBe(false)
    expect(showTransactionTimeOf({})).toBe(false)
    expect(showTransactionTimeOf({ appearance: null })).toBe(false)
    expect(showTransactionTimeOf({ appearance: {} })).toBe(false)
    expect(showTransactionTimeOf({ appearance: { show_transaction_time: false } })).toBe(false)
    // 脏数据(非 boolean)不当作开启
    expect(showTransactionTimeOf({ appearance: { show_transaction_time: 'true' as never } })).toBe(false)
    expect(showTransactionTimeOf({ appearance: { show_transaction_time: true } })).toBe(true)
  })

  it('切换偏好后派生值与行输出同步翻转,读取方不缓存', () => {
    const before = { appearance: { show_transaction_time: false } }
    const after = { appearance: { show_transaction_time: true } }
    // 关 → 开:行从仅日期变成到秒
    expect(renderRow(lunch, { showTransactionTime: showTransactionTimeOf(before) })).toMatch(dateOnly)
    expect(renderRow(lunch, { showTransactionTime: showTransactionTimeOf(after) })).toMatch(withSeconds)
    // 开 → 关:同一行立即回到仅日期,再来回切也不残留
    expect(renderRow(lunch, { showTransactionTime: showTransactionTimeOf(before) })).toMatch(dateOnly)
    expect(showTransactionTimeOf(after)).toBe(true)
    expect(showTransactionTimeOf(before)).toBe(false)
  })
})
