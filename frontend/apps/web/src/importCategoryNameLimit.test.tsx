// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCALE_STORAGE_KEY, LocaleProvider, ToastProvider } from '@beecount/ui'
import type { ImportFieldMapping, ImportStats, ImportSummary } from '@beecount/api-client'

import { importErrorReason, importErrorText } from './components/import/importErrorText'
import { dictionaries } from './i18n'
import { ImportPage } from './pages/sections/ImportPage'

const uploadImport = vi.fn()
vi.mock('@beecount/api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@beecount/api-client')>()),
  uploadImport: (...args: unknown[]) => uploadImport(...args),
}))
vi.mock('./context/AuthContext', () => ({ useAuth: () => ({ token: 'token' }) }))
vi.mock('./context/LedgersContext', () => ({
  useLedgers: () => ({
    ledgers: [{ ledger_id: 'lg_1', ledger_name: '日常账本' }],
    activeLedgerId: 'lg_1',
  }),
}))
vi.mock('./lib/pwa-intake', () => ({ consumePendingImportFile: () => null }))

const MAPPING: ImportFieldMapping = {
  tx_type: '类型', amount: '金额', happened_at: '时间', category_name: '分类', subcategory_name: null,
  account_name: null, from_account_name: null, to_account_name: null, note: null, tags: [],
  datetime_format: null, strip_currency_symbols: true, expense_is_negative: false,
}
const SERVER_MESSAGE =
  "category name exceeds 20 characters: '这是一个超过二十个字的全新分类名称来自导入文件'"

function summaryWith(parse_errors: ImportStats['parse_errors']): ImportSummary {
  return {
    import_token: 'import_token',
    expires_at: '2026-12-20T00:30:00Z',
    source_format: 'generic',
    headers: ['类型', '金额', '时间', '分类'],
    suggested_mapping: MAPPING,
    current_mapping: MAPPING,
    target_ledger_id: 'lg_1',
    dedup_strategy: 'skip_duplicates',
    auto_tag_names: [],
    stats: {
      total_rows: 2 - parse_errors.length,
      time_range_start: null,
      time_range_end: null,
      total_signed_amount: '-10.00',
      by_type: {
        expense_count: 2 - parse_errors.length,
        expense_total: '10.00',
        income_count: 0,
        income_total: '0',
        transfer_count: 0,
      },
      accounts: { new_names: [], matched_names: ['现金'] },
      categories: { new_names: [], matched_names: ['餐饮'] },
      tags: { new_names: [], matched_names: [] },
      skipped_dedup: 0,
      parse_errors,
      parse_errors_total: parse_errors.length,
      parse_warnings: [],
      parse_warnings_total: 0,
    },
    sample_rows: [],
    sample_transactions: [],
  }
}

const tooLong = {
  code: 'PARSE_CATEGORY_NAME_TOO_LONG',
  row_number: 2,
  field_name: 'category_name',
  message: SERVER_MESSAGE,
}
const other = {
  code: 'PARSE_INVALID_FIELD',
  row_number: 4,
  field_name: 'amount',
  message: "invalid amount 'abc'",
}

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  localStorage.setItem(LOCALE_STORAGE_KEY, 'zh-CN')
  uploadImport.mockReset()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })
  container.remove()
  localStorage.clear()
})

async function renderPreview(summary: ImportSummary): Promise<void> {
  uploadImport.mockResolvedValue(summary)
  await act(async () => {
    root.render(
      <MemoryRouter>
        <LocaleProvider dictionaries={dictionaries}>
          <ToastProvider>
            <ImportPage />
          </ToastProvider>
        </LocaleProvider>
      </MemoryRouter>,
    )
  })
  // 在「选择文件」里选一个 CSV,走真实的上传 → 预览流程。
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!
  Object.defineProperty(input, 'files', {
    value: [new File(['类型,金额,时间,分类'], 'names.csv', { type: 'text/csv' })],
    configurable: true,
  })
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

const button = (label: string) =>
  [...document.querySelectorAll('button')].find(
    (candidate) => candidate.textContent?.trim() === label
  )

describe('导入预览按行报分类名超长', () => {
  it('预览里按行列出「分类名超过 20 个字」,其它错误仍显示服务端原话', async () => {
    await renderPreview(summaryWith([tooLong, other]))
    expect(uploadImport).toHaveBeenCalledTimes(1)

    // 错误区默认折叠,标题带条数。
    const toggle = button('解析错误(2 条)— 必须修复后才能导入')!
    expect(toggle).toBeTruthy()
    expect(container.textContent).not.toContain('分类名超过')
    await act(async () => {
      toggle.click()
    })
    const [first, second] = [...toggle.parentElement!.querySelectorAll('li')]
    expect(first.textContent).toBe('L2 · 分类名超过 20 个字')
    expect(second.textContent).toBe("L4 · PARSE_INVALID_FIELD (amount) · invalid amount 'abc'")
  })

  it('有这种行错误时「确认导入」不可点 —— 预览拦下的行不会被带进执行', async () => {
    await renderPreview(summaryWith([tooLong]))
    const execute = button('确认导入 1 笔')!
    expect(execute.disabled).toBe(true)
  })

  it('没有行错误时「确认导入」照常可点', async () => {
    await renderPreview(summaryWith([]))
    const execute = button('确认导入 2 笔')!
    expect(execute.disabled).toBe(false)
  })

  it('英文界面下同一行错误显示英文文案', async () => {
    localStorage.setItem(LOCALE_STORAGE_KEY, 'en')
    await renderPreview(summaryWith([tooLong]))
    const toggle = button('Parse errors (1) — must fix before import')!
    await act(async () => {
      toggle.click()
    })
    expect(toggle.parentElement!.querySelector('li')!.textContent).toBe(
      'L2 · Category name exceeds 20 characters'
    )
  })

  it('执行阶段的错误弹窗同样用本地化原因,其它错误保留服务端 message', () => {
    const t = (key: string, params?: Record<string, string | number>) =>
      params ? `${key}${JSON.stringify(params)}` : key
    expect(importErrorText(tooLong, t)).toBe('import.stats.errors.categoryNameTooLong{"max":20}')
    expect(importErrorReason(tooLong, t)).toBe('import.stats.errors.categoryNameTooLong{"max":20}')
    expect(importErrorReason(other, t)).toBe("invalid amount 'abc'")
  })
})
