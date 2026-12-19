import { describe, expect, it, vi } from 'vitest'
import {
  CATEGORY_NAME_MAX_LENGTH,
  categoryNameTooLong,
  countVisibleChars,
  limitCategoryNameInput,
  takeVisibleChars,
} from '@beecount/web-features'

const LIMIT = CATEGORY_NAME_MAX_LENGTH
// ZWJ 家庭 emoji:可见 1 个字符,占 5 个码点、11 个 UTF-16 码元。
const FAMILY = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}'
const repeat = (char: string, times: number) => char.repeat(times)

describe('category name length counts what the user sees', () => {
  it('shares the server limit of 20', () => {
    expect(LIMIT).toBe(20)
  })

  it('counts Han characters, astral emoji and ZWJ sequences as one each', () => {
    expect(countVisibleChars(repeat('餐', LIMIT))).toBe(LIMIT)
    expect(countVisibleChars('😀😀')).toBe(2)
    expect(countVisibleChars(repeat(FAMILY, 3))).toBe(3)
    expect(countVisibleChars('e\u0301')).toBe(1) // e + combining acute
    expect(countVisibleChars('')).toBe(0)
  })

  it('takes the first n visible characters without splitting a sequence', () => {
    expect(takeVisibleChars(`${repeat('😀', 10)}${FAMILY}${repeat('餐', 12)}`, LIMIT)).toBe(
      `${repeat('😀', 10)}${FAMILY}${repeat('餐', 9)}`
    )
  })

  it('falls back to code points where Intl.Segmenter is unavailable', async () => {
    vi.resetModules()
    vi.stubGlobal('Intl', { Segmenter: undefined })
    try {
      const fresh = await import('../../../packages/web-features/src/lib/categoryNameLimit')
      expect(fresh.countVisibleChars(repeat('餐', LIMIT))).toBe(LIMIT)
      // 降级后不拆代理对,但也不再合并 ZWJ 序列 / 组合字符。
      expect(fresh.countVisibleChars('😀😀')).toBe(2)
      expect(fresh.countVisibleChars(FAMILY)).toBe(5)
      expect(fresh.limitCategoryNameInput(repeat('餐', LIMIT + 1), '').limited).toBe(true)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('limitCategoryNameInput (输入限制)', () => {
  it('keeps input within the limit untouched', () => {
    expect(limitCategoryNameInput(repeat('餐', LIMIT), repeat('餐', LIMIT - 1))).toEqual({
      value: repeat('餐', LIMIT),
      limited: false,
    })
  })

  it('blocks the 21st visible character and reports it', () => {
    const atLimit = repeat('餐', LIMIT)
    const attempt = (extra: string) => limitCategoryNameInput(`${atLimit}${extra}`, atLimit)
    expect(attempt('饮')).toEqual({ value: atLimit, limited: true })
    // 被拦之后再敲,值仍是前 20 个。
    expect(attempt('饮料')).toEqual({ value: atLimit, limited: true })
  })

  it('cuts a long paste down to the first 20 visible characters', () => {
    const pasted = `${repeat('😀', 10)}${FAMILY}${repeat('餐', 12)}`
    expect(limitCategoryNameInput(pasted, '')).toEqual({
      value: `${repeat('😀', 10)}${FAMILY}${repeat('餐', 9)}`,
      limited: true,
    })
  })

  it('cuts a paste at the end down to what fits', () => {
    expect(limitCategoryNameInput(`${repeat('餐', 17)}${repeat('饮', 6)}`, repeat('餐', 17))).toEqual({
      value: repeat('餐', 17) + repeat('饮', 3),
      limited: true,
    })
  })

  it('leaves the name untouched when a character typed in the middle does not fit', () => {
    const atLimit = '日常生活开支分类名称上限测试用例示例数据'
    expect(limitCategoryNameInput(`${atLimit.slice(0, 4)}的${atLimit.slice(4)}`, atLimit)).toEqual({
      value: atLimit,
      limited: true,
    })
    const emojiAtLimit = repeat('😀', 20)
    expect(limitCategoryNameInput(`${repeat('😀', 10)}x${repeat('😀', 10)}`, emojiAtLimit)).toEqual({
      value: emojiAtLimit,
      limited: true,
    })
  })

  it('keeps what surrounds the caret when a paste in the middle only partly fits', () => {
    const previous = '甲乙丙丁戊己庚辛壬癸'
    const pasted = '一二三四五六七八九十甲乙丙丁'
    const [head, tail] = [previous.slice(0, 5), previous.slice(5)]
    expect(limitCategoryNameInput(`${head}${pasted}${tail}`, previous)).toEqual({
      value: `${head}${pasted.slice(0, 10)}${tail}`,
      limited: true,
    })
  })

  it('keeps what surrounds a replaced selection when the replacement only partly fits', () => {
    const atLimit = '日常生活开支分类名称上限测试用例示例数据'
    // 选中前 3 个字「日常生」,换成 7 个字:只有 3 个字的位置,收到「换成的」为止。
    expect(limitCategoryNameInput(`换成的新名字呀${atLimit.slice(3)}`, atLimit)).toEqual({
      value: `换成的${atLimit.slice(3)}`,
      limited: true,
    })
  })

  it('counts a ZWJ family emoji as one visible character', () => {
    expect(limitCategoryNameInput(repeat(FAMILY, LIMIT), '')).toEqual({
      value: repeat(FAMILY, LIMIT),
      limited: false,
    })
    expect(limitCategoryNameInput(repeat(FAMILY, LIMIT + 1), repeat(FAMILY, LIMIT))).toEqual({
      value: repeat(FAMILY, LIMIT),
      limited: true,
    })
  })

  it('lets an existing over-limit name shrink or be rewritten, but not grow', () => {
    const legacy = repeat('旧', 23)
    // 存量内容不被截断:删一个字(仍超限)照常保留。
    expect(limitCategoryNameInput(repeat('旧', 22), legacy)).toEqual({
      value: repeat('旧', 22),
      limited: false,
    })
    expect(limitCategoryNameInput(repeat('旧', LIMIT), legacy)).toEqual({
      value: repeat('旧', LIMIT),
      limited: false,
    })
    // 等长改写(选中一个字替换掉)照常保留。
    expect(limitCategoryNameInput(`新${legacy.slice(1)}`, legacy)).toEqual({
      value: `新${legacy.slice(1)}`,
      limited: false,
    })
    // 再往长里改:保持原值并提示。
    expect(limitCategoryNameInput(`${legacy}新`, legacy)).toEqual({ value: legacy, limited: true })
  })
})

describe('categoryNameTooLong (保存校验)', () => {
  it('rejects a new name over the limit', () => {
    expect(categoryNameTooLong(repeat('餐', LIMIT))).toBe(false)
    expect(categoryNameTooLong(repeat('餐', LIMIT + 1))).toBe(true)
  })

  it('lets an unchanged existing over-limit name through so other fields still save', () => {
    const legacy = repeat('旧', 23)
    expect(categoryNameTooLong(legacy, legacy)).toBe(false)
    expect(categoryNameTooLong(`  ${legacy}  `, legacy)).toBe(false) // 先 trim 再比,与服务端一致
    expect(categoryNameTooLong(`${legacy}新`, legacy)).toBe(true)
    expect(categoryNameTooLong(legacy.slice(1), legacy)).toBe(true) // 改短了但仍在 20 以上
    expect(categoryNameTooLong(legacy.slice(0, LIMIT), legacy)).toBe(false)
    // 找不到正在编辑的分类时按新名字处理。
    expect(categoryNameTooLong(legacy, null)).toBe(true)
  })
})
