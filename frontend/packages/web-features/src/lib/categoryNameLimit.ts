/**
 * 分类名称长度上限 —— 与服务端 `CATEGORY_NAME_MAX_LENGTH`
 * (src/category_names.py)是同一个数,改动时两处一起改。
 *
 * Web 与 App 按「用户可见字符」(grapheme)计数:一个汉字、一个 emoji、一个
 * ZWJ 组合 emoji(家庭、情侣)都算 1 个。服务端按码点计,所以组合 emoji 这类
 * 「一个可见字符占多个码点」的输入,服务端可能比这里更早拒绝 —— 已知残余差异。
 */
export const CATEGORY_NAME_MAX_LENGTH = 20

type GraphemeSegmenter = { segment(input: string): Iterable<{ segment: string }> }

// 本包 target 是 ES2020,`Intl.Segmenter` 的类型声明在 ES2022 lib 里才有,所以按
// 结构取构造器。运行时没有(旧 Firefox)就按码点计。
let cachedSegmenter: GraphemeSegmenter | null | undefined

function graphemeSegmenter(): GraphemeSegmenter | null {
  if (cachedSegmenter !== undefined) return cachedSegmenter
  const Segmenter = (
    Intl as unknown as {
      Segmenter?: new (locale?: string, options?: { granularity: 'grapheme' }) => GraphemeSegmenter
    }
  ).Segmenter
  cachedSegmenter = Segmenter ? new Segmenter(undefined, { granularity: 'grapheme' }) : null
  return cachedSegmenter
}

function* visibleChars(value: string): Generator<string> {
  const segmenter = graphemeSegmenter()
  if (segmenter) {
    for (const part of segmenter.segment(value)) yield part.segment
    return
  }
  // 降级:字符串迭代器按码点走,不会把代理对拆开。
  yield* value
}

/** 用户可见字符数(grapheme)。 */
export function countVisibleChars(value: string): number {
  let count = 0
  for (const _ of visibleChars(value)) count++
  return count
}

/** 前 max 个可见字符。 */
export function takeVisibleChars(value: string, max: number): string {
  let out = ''
  let count = 0
  for (const char of visibleChars(value)) {
    if (count >= max) break
    out += char
    count++
  }
  return out
}

export type LimitedNameInput = { value: string; limited: boolean }

/**
 * 把 `previous` → `next` 这一次编辑拆成「没动的开头 / 这次输进去的 / 没动的结尾」。
 * 按码点比较,不会把代理对切在半截。
 */
type NameEdit = { prefix: string; inserted: string; suffix: string }

function splitEdit(previous: string, next: string): NameEdit {
  const before = Array.from(previous)
  const after = Array.from(next)
  let head = 0
  while (head < before.length && head < after.length && before[head] === after[head]) head++
  let tail = 0
  while (
    tail < before.length - head &&
    tail < after.length - head &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  ) {
    tail++
  }
  return {
    prefix: before.slice(0, head).join(''),
    inserted: after.slice(head, after.length - tail).join(''),
    suffix: before.slice(before.length - tail).join(''),
  }
}

/**
 * 把一次输入收进上限内,`previous` 是这次输入之前(已在上限内)的名称。
 *
 * - 没超:原样保留。
 * - 超了,且 `previous` 没超:光标前后的已有内容一个字不动,只收这次输入里放得下的
 *   部分(与原生 `maxlength` 一致)。在末尾续写第 21 个字 = 一个字都收不进来,值
 *   不变;粘贴一大段 = 截到放得下为止;在中间补字同理,不会为了腾位置删掉末尾的字。
 * - `previous` 本身就超(编辑上限收紧前建的存量分类):不截断存量内容,只允许
 *   变短或等长改写;再往长里改就保持原值。
 *
 * `limited` 表示这次输入被上限截短或拦下了,用来给用户出提示。
 */
export function limitCategoryNameInput(
  next: string,
  previous: string,
  max: number = CATEGORY_NAME_MAX_LENGTH
): LimitedNameInput {
  const nextCount = countVisibleChars(next)
  if (nextCount <= max) return { value: next, limited: false }
  const previousCount = countVisibleChars(previous)
  if (previousCount > max) {
    return nextCount > previousCount
      ? { value: previous, limited: true }
      : { value: next, limited: false }
  }
  const { prefix, inserted, suffix } = splitEdit(previous, next)
  const room = max - countVisibleChars(prefix) - countVisibleChars(suffix)
  const value = `${prefix}${takeVisibleChars(inserted, room)}${suffix}`
  // 极端情况(编辑落在一个组合字符的中间)拼出来仍可能超限,退回整串截断。
  return countVisibleChars(value) <= max
    ? { value, limited: true }
    : { value: takeVisibleChars(next, max), limited: true }
}

/**
 * 名称作为「新名字」是否超限,保存前用。与正在编辑的分类现名相同(存量超长
 * 分类只改图标 / 父级)时放行 —— 和服务端 `category_name_too_long` 同一条规则。
 */
export function categoryNameTooLong(name: string, currentName?: string | null): boolean {
  const normalized = name.trim()
  if (countVisibleChars(normalized) <= CATEGORY_NAME_MAX_LENGTH) return false
  return normalized !== (currentName ?? '').trim()
}
