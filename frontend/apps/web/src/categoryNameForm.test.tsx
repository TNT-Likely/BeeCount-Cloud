// @vitest-environment happy-dom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceCategory } from '@beecount/api-client'
import { LOCALE_STORAGE_KEY, LocaleProvider } from '@beecount/ui'
import {
  CATEGORY_NAME_MAX_LENGTH,
  CategoriesPanel,
  categoryDefaults,
  type CategoryForm,
} from '@beecount/web-features'
import { dictionaries } from './i18n'

const LIMIT = CATEGORY_NAME_MAX_LENGTH
const repeat = (char: string, times: number) => char.repeat(times)
const FAMILY_EMOJI = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}' // 可见 1 个字符
// 上限收紧前(服务端还允许 255)建下的分类名。
const LEGACY_NAME = '这是早期通过CSV导入带进来的超长分类名称之一'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// Dialog 组件在 React dev 构建下的两条既有警告,与这里的表单行为无关,不混进
// 测试输出;其它 console.error 照常透出。
const KNOWN_DEV_WARNINGS = [
  'Function components cannot be given refs',
  'Missing `Description` or `aria-describedby={undefined}` for {DialogContent}',
]

function muteKnownWarnings(level: 'error' | 'warn') {
  const original = console[level]
  const spy = vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
    if (!KNOWN_DEV_WARNINGS.some((text) => String(args[0]).includes(text))) original(...args)
  })
  return () => spy.mockRestore()
}

let container: HTMLDivElement
let root: Root
let restoreConsole: () => void
/** 保存时提交出去的表单。 */
let saves: CategoryForm[]

function Harness({
  initial,
  rows,
  open,
}: {
  initial: CategoryForm
  rows: WorkspaceCategory[]
  open: boolean
}) {
  // 页面每次打开编辑都用行数据重填表单、再打开弹窗;这里在同一轮渲染里模拟。
  const [form, setForm] = useState(initial)
  const [filledWith, setFilledWith] = useState(initial)
  if (filledWith !== initial) {
    setFilledWith(initial)
    setForm(initial)
  }
  return (
    <LocaleProvider dictionaries={dictionaries}>
      <CategoriesPanel
        dialogOnlyMode
        dialogOpen={open}
        canManage
        form={form}
        rows={rows}
        onFormChange={setForm}
        onSave={async () => {
          saves.push(form)
          return true
        }}
        onReset={() => undefined}
        onEdit={() => undefined}
      />
    </LocaleProvider>
  )
}

const category = (id: string, name: string): WorkspaceCategory => ({
  id, name, kind: 'expense', level: 1, sort_order: 0, icon: null, icon_type: null,
  parent_name: null, parent_sync_id: null, last_change_id: 0, tx_count: 0,
  ledger_id: null, ledger_name: null, created_by_user_id: null, created_by_email: null,
})

const editing = (row: WorkspaceCategory, patch: Partial<CategoryForm> = {}): CategoryForm => ({
  ...categoryDefaults(),
  editingId: row.id,
  name: row.name,
  ...patch,
})

/** 弹窗里的第一个文本框就是名称(其余选择器都是按钮)。 */
function nameInput(): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>('[role="dialog"] input:not([type="file"])')
  if (!input) throw new Error('name input is not rendered')
  return input
}

/** 名称输入框正下方的那行提示:平时是说明(灰),超限时是错误(红)。 */
function nameHint(): { text: string; error: boolean } {
  const hint = nameInput().nextElementSibling
  if (!(hint instanceof HTMLParagraphElement)) throw new Error('name hint is not rendered')
  return { text: hint.textContent ?? '', error: hint.classList.contains('text-destructive') }
}

const hint = (error: boolean) => ({
  text: error ? `分类名称最多 ${LIMIT} 个字。` : `名称最多 ${LIMIT} 个字`,
  error,
})

/** 像键入 / 粘贴那样改输入框的值并派发 input 事件(绕过 React 的值追踪)。 */
function setValue(value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  setter.call(nameInput(), value)
}

function type(value: string) {
  act(() => {
    setValue(value)
    nameInput().dispatchEvent(new InputEvent('input', { bubbles: true }))
  })
}

async function render(initial: CategoryForm, rows: WorkspaceCategory[] = [], open = true) {
  await act(async () => {
    root.render(<Harness initial={initial} rows={rows} open={open} />)
  })
}

async function clickSave(label: string) {
  const button = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
    (candidate) => candidate.textContent === label
  )
  if (!button) throw new Error(`save button "${label}" is not rendered`)
  await act(async () => {
    button.click()
  })
}

beforeEach(() => {
  const restorers = [muteKnownWarnings('error'), muteKnownWarnings('warn')]
  restoreConsole = () => restorers.forEach((restore) => restore())
  localStorage.setItem(LOCALE_STORAGE_KEY, 'zh-CN')
  saves = []
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })
  restoreConsole()
  container.remove()
  localStorage.clear()
})

describe('分类名称表单的上限与提示', () => {
  it('名称输入框常驻提示上限,数字来自同一个常量', async () => {
    await render(categoryDefaults())
    expect(nameHint()).toEqual(hint(false))
  })

  it('20 个字可以输入并保存', async () => {
    await render(categoryDefaults())
    const atLimit = repeat('餐', LIMIT)
    type(atLimit)
    expect(nameInput().value).toBe(atLimit)
    expect(nameHint()).toEqual(hint(false))
    await clickSave('新建分类')
    expect(saves.map((form) => form.name)).toEqual([atLimit])
  })

  it('第 21 个字被拦并出提示,删回上限内提示恢复', async () => {
    await render(categoryDefaults())
    const atLimit = repeat('餐', LIMIT)
    type(atLimit)
    type(`${atLimit}饮`)
    expect(nameInput().value).toBe(atLimit)
    expect(nameHint()).toEqual(hint(true))
    await clickSave('新建分类')
    expect(saves.map((form) => form.name)).toEqual([atLimit])

    type(repeat('餐', LIMIT - 1))
    expect(nameHint()).toEqual(hint(false))
  })

  it('被拦之后继续敲,输入框里仍是前 20 个字', async () => {
    await render(categoryDefaults())
    const atLimit = repeat('餐', LIMIT)
    type(`${atLimit}饮`)
    type(`${atLimit}饮料`)
    expect(nameInput().value).toBe(atLimit)
    expect(nameHint()).toEqual(hint(true))
  })

  it('名称中间补字放不下时,一个字都不收,已有内容不动', async () => {
    await render(categoryDefaults())
    const atLimit = `日常生活${repeat('餐', LIMIT - 4)}`
    type(atLimit)
    type(`${atLimit.slice(0, 4)}的${atLimit.slice(4)}`)
    expect(nameInput().value).toBe(atLimit)
    expect(nameHint()).toEqual(hint(true))
  })

  it('一次粘贴超长内容时截到前 20 个字并出提示', async () => {
    await render(categoryDefaults())
    type(repeat('餐', LIMIT + 5))
    expect(nameInput().value).toBe(repeat('餐', LIMIT))
    expect(nameHint()).toEqual(hint(true))
  })

  it('按可见字符计:ZWJ 家庭 emoji 一个算一个', async () => {
    await render(categoryDefaults())
    type(FAMILY_EMOJI.repeat(LIMIT))
    expect(nameInput().value).toBe(FAMILY_EMOJI.repeat(LIMIT))
    expect(nameHint()).toEqual(hint(false))
    type(FAMILY_EMOJI.repeat(LIMIT + 1))
    expect(nameInput().value).toBe(FAMILY_EMOJI.repeat(LIMIT))
    expect(nameHint()).toEqual(hint(true))
  })

  it('输入法合成过程中不截断,候选词上屏后再收口', async () => {
    await render(categoryDefaults())
    const prefix = repeat('餐', LIMIT - 2)
    type(prefix)
    act(() => {
      nameInput().dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    })
    // 拼音字母先把长度顶过上限:原样保留,不出提示,否则候选词会被截坏。
    type(`${prefix}zhegesha`)
    expect(nameInput().value).toBe(`${prefix}zhegesha`)
    expect(nameHint()).toEqual(hint(false))

    // 上屏 3 个汉字,共 21 个 → 截到 20 并提示。
    act(() => {
      setValue(repeat('餐', LIMIT + 1))
      const end = new CompositionEvent('compositionend', { bubbles: true, data: '这是啥' })
      nameInput().dispatchEvent(end)
    })
    type(repeat('餐', LIMIT + 1)) // Chrome 在 compositionend 之后还会派发一个 input 事件
    expect(nameInput().value).toBe(repeat('餐', LIMIT))
    expect(nameHint()).toEqual(hint(true))
  })

  it('编辑存量超长分类:名称没变时照常保存其它字段', async () => {
    const row = category('cat_legacy', LEGACY_NAME)
    await render(editing(row, { icon: 'restaurant' }), [row])
    expect(nameInput().value).toBe(LEGACY_NAME)
    expect(nameHint()).toEqual(hint(false))

    await clickSave('更新分类')
    expect(saves.map((form) => [form.name, form.icon])).toEqual([[LEGACY_NAME, 'restaurant']])
  })

  it('编辑存量超长分类:往长里改被拦,改到 20 以内才能保存', async () => {
    const row = category('cat_legacy', LEGACY_NAME)
    await render(editing(row), [row])

    type(`${LEGACY_NAME}新`)
    expect(nameInput().value).toBe(LEGACY_NAME)
    expect(nameHint()).toEqual(hint(true))

    // 删一个字仍超限:输入框不截存量内容,留到保存时拦。
    type(LEGACY_NAME.slice(1))
    expect(nameInput().value).toBe(LEGACY_NAME.slice(1))
    expect(nameHint()).toEqual(hint(false))
    await clickSave('更新分类')
    expect(saves).toEqual([])
    expect(nameHint()).toEqual(hint(true))

    type(repeat('餐', LIMIT))
    await clickSave('更新分类')
    expect(saves.map((form) => form.name)).toEqual([repeat('餐', LIMIT)])
  })

  it('关掉弹窗再打开同一个分类,以行里的名称重新起步,存量名称不被截断', async () => {
    const row = category('cat_legacy', LEGACY_NAME)
    await render(editing(row), [row])
    type(repeat('餐', LIMIT)) // 这次改到 20 个字但不保存
    expect(nameInput().value).toBe(repeat('餐', LIMIT))

    await render(editing(row), [row], false)
    await render(editing(row), [row])
    expect(nameInput().value).toBe(LEGACY_NAME)
    type(`${LEGACY_NAME}新`)
    expect(nameInput().value).toBe(LEGACY_NAME)
    expect(nameHint()).toEqual(hint(true))
  })

  it('提示文案走 i18n,英文界面同样由常量填数字', async () => {
    localStorage.setItem(LOCALE_STORAGE_KEY, 'en')
    await render(categoryDefaults())
    expect(nameHint().text).toBe(`Up to ${LIMIT} characters`)
    type(repeat('a', LIMIT + 1))
    expect(nameHint()).toEqual({
      text: `Category name can be at most ${LIMIT} characters.`,
      error: true,
    })
  })
})
