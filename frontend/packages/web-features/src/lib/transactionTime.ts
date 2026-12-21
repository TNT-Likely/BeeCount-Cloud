/**
 * 交易时间(#166):`<input type="datetime-local">` 与展示共用的时间换算。
 *
 * 精度口径:Web / App 的时间精度上限均为秒 —— 控件 value 没有毫秒段,经控件编辑
 * 保存后毫秒归零(App 同样只到秒)。
 */

const pad = (n: number) => String(n).padStart(2, '0')

/**
 * 交易时间控件的可选下限(本地时区),与 App 转盘的 `minYear: 2000` 一致。
 *
 * 只设上限时,Chrome 的年份段在上限那一年再按 ↑ 会环绕到浏览器内部的最小年份 0001
 * (实测);补上下限后环绕到 2000。早于 2000 年的历史交易照样回显,各段也可照常步进。
 */
export const TRANSACTION_TIME_MIN_LOCAL = '2000-01-01T00:00:00'

/**
 * 把后端 ISO 时间(可能带 Z / 毫秒 / 时区 offset)转成 `<input type="datetime-local">`
 * 期望的 `YYYY-MM-DDTHH:mm:ss` 字符串。用本地时区展示,避免用户看到的时间跟记录
 * 时间错位一个时区。空值 / 非法值 → ''。
 */
export function isoToDatetimeLocal(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return (
    // 年份补足 4 位:键入年份时浏览器会先给出 0002 / 0020 这类进行中的值,不补位就不是
    // 合法的 datetime-local 字符串,控件值会被清空。
    `${String(d.getFullYear()).padStart(4, '0')}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  )
}

/**
 * datetime-local 返回的本地时间字符串(`YYYY-MM-DDTHH:mm:ss`)反序列化成后端想要的 ISO。
 *
 * `new Date('2026-04-17T23:32:05')` 不带时区 → 按浏览器本地时区解析,toISOString()
 * 再转 UTC。秒随控件 value 原样带出 —— 控件 `step=1` 才会吐秒段(`step=60` 时秒段
 * 恒为 :00),所以时间控件的 step 必须保持 1,否则秒在这里被抹掉。
 * 空值 / 非法值 → fallback。
 */
export function datetimeLocalToIso(local: string, fallback: string): string {
  if (!local) return fallback
  const d = new Date(local)
  if (Number.isNaN(d.getTime())) return fallback
  return d.toISOString()
}

/**
 * `local` 是否晚于 `max`(两者都是 datetime-local 的本地字符串,秒段可有可无)。
 * 任一无法解析 → false:空值 / 非法输入不算「未来」,交给 datetimeLocalToIso 按原
 * 语义 fallback。
 */
export function isAfterDatetimeLocal(local: string, max: string | null | undefined): boolean {
  if (!local || !max) return false
  const value = new Date(local).getTime()
  const limit = new Date(max).getTime()
  if (Number.isNaN(value) || Number.isNaN(limit)) return false
  return value > limit
}

/**
 * 交易时间的展示文案(本地时区)。
 *
 * - `'datetime'`:`YYYY-MM-DD HH:mm:ss` —— 详情弹窗始终用这个精度(与 App 详情一致,
 *   不受「显示交易时间」偏好影响);偏好开启时列表行也用它。
 * - `'date'`:`YYYY-MM-DD` —— 偏好关闭时的列表行,只显示日期。
 */
export function formatTransactionTime(
  value: string | null | undefined,
  mode: 'date' | 'datetime'
): string {
  if (!value) return '-'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return value
  const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  if (mode === 'date') return date
  return `${date} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}
