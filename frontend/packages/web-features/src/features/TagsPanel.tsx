import { useMemo, useState, type ChangeEvent } from 'react'

import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  EmptyState,
  Input,
  Label,
  useT
} from '@beecount/ui'

import type { ReadTag } from '@beecount/api-client'

import type { TagForm } from '../forms'
import { useSingleFlight } from '../lib/singleFlight'
import {
  TAG_COLOR_PALETTE,
  tagTextColorOn
} from '../lib/tagColorPalette'

type TagsPanelProps = {
  form: TagForm
  rows: ReadTag[]
  canManage: boolean
  showCreatorColumn?: boolean
  onPin?: (row: ReadTag) => void
  onMerge?: (row: ReadTag) => void
  onOrder?: (ids: string[]) => void
  onClean?: (rows: ReadTag[]) => void
  /** 按 tag.id 查询的统计（交易数/支出/收入），未传则不展开详情。 */
  statsById?: Record<string, { count: number; expense: number; income: number }>
  onFormChange: (next: TagForm) => void
  /** 触发"新建"流程:外层负责把 form 重置成 tagDefaults() 并打开 dialog。 */
  onCreate?: () => void
  onSave: () => Promise<boolean> | boolean
  onReset: () => void
  onEdit: (row: ReadTag) => void
  onDelete?: (row: ReadTag) => void
  /** 点击卡片（非编辑/删除按钮）触发：外层用来打开"标签详情+交易"弹窗。 */
  onClickTag?: (tag: ReadTag) => void
}

/**
 * 标签管理面板。
 *
 * 这一版加了:
 * - "新建标签" 按钮(顶部右上角,以及 EmptyState CTA)
 * - 编辑/新建对话框里的 20 色调色板(`TAG_COLOR_PALETTE`,跟 app 一一对齐)
 * - 前端查重:保存前先用现有 `rows`(workspace tags,已经按用户作用域查回)
 *   检查同名,不让用户走完一圈 server 才报错。server 自身仍然兜底 dedup,
 *   双重保险。
 */
export function TagsPanel({
  form,
  rows,
  canManage,
  showCreatorColumn = false,
  statsById,
  onFormChange,
  onCreate,
  onSave,
  onReset,
  onEdit,
  onDelete,
  onPin, onMerge, onOrder, onClean,
  onClickTag
}: TagsPanelProps) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [duplicateError, setDuplicateError] = useState<string | null>(null)
  // #450 同款:保存请求返回前的连点会重复创建 —— 单飞守卫 + 按钮禁用。
  const { saving, guard } = useSingleFlight()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('all')
  const [sort, setSort] = useState('custom')
  const count = (tag: ReadTag) => statsById?.[tag.id]?.count ?? 0
  const unused = (tag: ReadTag) => !count(tag) && !tag.rule_count
  const visible = rows.filter(row => row.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()) &&
    (filter === 'all' || (filter === 'pinned' && row.pinned) || (filter === 'rules' && row.rule_count) ||
      (filter === 'unused' && unused(row))))
    .sort((a,b) => {
      if (sort === 'name') return a.name.localeCompare(b.name)
      if (sort === 'count') return count(b) - count(a)
      if (sort === 'recent') return (b.last_used ?? '').localeCompare(a.last_used ?? '')
      return Number(!!b.pinned) - Number(!!a.pinned) || (a.sort_order ?? 0) - (b.sort_order ?? 0)
    })
  const ordered = filter === 'all' && !query && sort === 'custom'
  const move = (index: number, by: number) => {
    const ids = visible.map(row => row.id)
    ids.splice(index + by, 0, ...ids.splice(index,1))
    onOrder?.(ids)
  }
  const fmt = (v: number) =>
    v.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

  // 同名查重:把当前用户已有标签名字小写化收成 Set,提交时 O(1) 查。编辑模
  // 式下排除自己 (form.editingId 对应的行) 以允许"改色不改名"。
  // rows 是 fetchWorkspaceTags 返回的,已经按 current_user.id 过滤,所以这
  // 里的 dedup 自然是"用户作用域"的,不是单账本作用域。
  const existingNamesLower = useMemo(() => {
    const set = new Set<string>()
    for (const row of rows) {
      if (form.editingId && row.id === form.editingId) continue
      const name = (row.name || '').trim().toLowerCase()
      if (name) set.add(name)
    }
    return set
  }, [rows, form.editingId])

  const startCreate = () => {
    if (!canManage) return
    setDuplicateError(null)
    onCreate?.()
    setOpen(true)
  }

  const startEdit = (row: ReadTag) => {
    setDuplicateError(null)
    onEdit(row)
    setOpen(true)
  }

  const handleSave = async () => {
    const trimmed = form.name.trim()
    if (!trimmed) {
      setDuplicateError(t('tags.error.nameRequired'))
      return
    }
    if (existingNamesLower.has(trimmed.toLowerCase())) {
      setDuplicateError(t('tags.error.nameDuplicate'))
      return
    }
    setDuplicateError(null)
    const success = await onSave()
    if (success) {
      setOpen(false)
    }
  }

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Input className="min-w-32 flex-1" type="search" aria-label={t('tags.search')}
          placeholder={t('tags.search')} value={query} onChange={event => setQuery(event.target.value)} />
        <select className="h-10 rounded-lg border bg-background px-3" aria-label={t('tags.filter')} value={filter}
          onChange={event => setFilter(event.target.value)}>
          {['all','pinned','rules','unused'].map(key => <option key={key} value={key}>{t(`tags.${key}`)}</option>)}
        </select>
        <select className="h-10 rounded-lg border bg-background px-3" aria-label={t('tags.sort')} value={sort}
          onChange={event => setSort(event.target.value)}>
          {['custom','count','recent','name'].map(key => <option key={key} value={key}>{t(`tags.${key}`)}</option>)}
        </select>
        {canManage && onClean && <Button variant="outline" disabled={!visible.some(unused)}
          onClick={() => onClean(visible.filter(unused))}>{t('tags.clean')}</Button>}
        {onCreate && canManage && <Button onClick={startCreate}>{t('tags.button.create')}</Button>}
      </div>
      {rows.length === 0 ? (
        <EmptyState
          icon={
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none"
                 stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"
                 strokeLinejoin="round">
              <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" />
              <circle cx="7" cy="7" r="1.5" />
            </svg>
          }
          title={t('tags.empty.title')}
          description={t('tags.empty.desc')}
          action={
            onCreate && canManage ? (
              <Button onClick={startCreate}>{t('tags.button.create')}</Button>
            ) : undefined
          }
        />
      ) : (
        <div className="divide-y rounded-2xl border bg-card">
          {!visible.length && <p className="p-5 text-center text-muted-foreground">{t('tags.noResult')}</p>}
          {visible.map((row,index) => {
            const stats = statsById?.[row.id]
            return (
              <div key={row.id} className="flex items-center gap-2 px-3 py-2">
                {onPin && <button className="p-2 text-lg text-amber-500" aria-pressed={!!row.pinned}
                  aria-label={t('tags.pinned') + ' ' + row.name} onClick={() => onPin(row)}>{row.pinned ? '★' : '☆'}</button>}
                <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => onClickTag?.(row)}>
                  <span className="h-3 w-3 shrink-0 rounded-full" style={{background: row.color || '#94a3b8'}} />
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{row.name}</span>
                    <span className="block text-xs text-muted-foreground">
                      {count(row)} {t('tags.count.unit')} · {t('tags.rules')} {row.rule_count ?? 0}
                      {showCreatorColumn && (row.created_by_email || row.created_by_user_id)}
                    </span>
                  </span>
                </button>
                {stats && <div className="hidden gap-6 pr-4 text-right text-sm tabular-nums md:flex">
                  <span className="w-32 text-expense">− {fmt(stats.expense)}</span>
                  <span className="w-32 text-income">+ {fmt(stats.income)}</span>
                </div>}
                {canManage && <details className="relative">
                  <summary className="cursor-pointer list-none rounded-lg p-3 hover:bg-muted" aria-label={t('tags.more') + ' ' + row.name}>•••</summary>
                  <div className="absolute right-0 z-20 grid min-w-36 gap-1 rounded-xl border bg-popover p-2 shadow-lg"
                    onClick={event => event.currentTarget.parentElement?.removeAttribute('open')}>
                    <Button variant="ghost" onClick={() => startEdit(row)}>{t('common.edit')}</Button>
                    {onMerge && rows.length>1 && <Button variant="ghost" onClick={() => onMerge(row)}>{t('tags.merge')}</Button>}
                    {ordered && onOrder && [-1,1].map(by => <Button key={by} variant="ghost"
                      disabled={!visible[index+by] || !!visible[index+by].pinned!==!!row.pinned}
                      onClick={() => move(index,by)}>{t(by===1?'tags.down':'tags.up')}</Button>)}
                    {onDelete && <Button variant="ghost" className="text-destructive" onClick={() => onDelete(row)}>{t('common.delete')}</Button>}
                  </div>
                </details>}
              </div>
            )
          })}
        </div>
      )}

      <Dialog open={open} onOpenChange={(next) => {
        setOpen(next)
        if (!next) setDuplicateError(null)
      }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{form.editingId ? t('tags.button.update') : t('tags.button.create')}</DialogTitle>
          </DialogHeader>
          <div className="grid gap-4">
            {/* 名称 */}
            <div className="space-y-1">
              <Label>{t('tags.table.name')}</Label>
              <Input
                placeholder={t('tags.placeholder.name')}
                value={form.name}
                onChange={(event: ChangeEvent<HTMLInputElement>) => {
                  // 用户输入时清掉错误提示,避免改完字还红着不放
                  if (duplicateError) setDuplicateError(null)
                  onFormChange({ ...form, name: event.target.value })
                }}
              />
              {duplicateError ? (
                <p className="text-xs text-destructive">{duplicateError}</p>
              ) : null}
            </div>

            {/* 颜色选择器:20 色调色板,grid 布局排成两行 */}
            <div className="space-y-2">
              <Label>{t('tags.table.color')}</Label>
              <div className="flex flex-wrap gap-2">
                {TAG_COLOR_PALETTE.map((hex) => {
                  const isSelected = form.color.toUpperCase() === hex.toUpperCase()
                  const checkColor = tagTextColorOn(hex)
                  return (
                    <button
                      key={hex}
                      type="button"
                      aria-label={hex}
                      title={hex}
                      onClick={() => onFormChange({ ...form, color: hex })}
                      className={`flex h-9 w-9 items-center justify-center rounded-full transition-all ${
                        isSelected
                          ? 'scale-110 ring-2 ring-offset-2 ring-foreground ring-offset-background shadow-md'
                          : 'hover:scale-105'
                      }`}
                      style={{ background: hex }}
                    >
                      {isSelected ? (
                        <svg
                          width="16"
                          height="16"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke={checkColor}
                          strokeWidth="3"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden
                        >
                          <polyline points="20 6 9 17 4 12" />
                        </svg>
                      ) : null}
                    </button>
                  )
                })}
              </div>
            </div>

            {/* 预览:用当前选的 color + name 渲染一个 hashtag 徽章,所见即所得 */}
            <div className="space-y-1">
              <Label>{t('tags.preview')}</Label>
              <div className="flex items-center gap-2 rounded-lg border border-border/40 bg-card/60 px-3 py-2">
                <span
                  className="flex h-7 w-7 items-center justify-center rounded-lg text-sm font-bold text-white shadow-sm"
                  style={{ background: form.color || '#94a3b8' }}
                >
                  #
                </span>
                <span className="text-sm font-medium">
                  {form.name.trim() || t('tags.placeholder.name')}
                </span>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                onReset()
                setDuplicateError(null)
                setOpen(false)
              }}
            >
              {t('dialog.cancel')}
            </Button>
            <Button
              disabled={!canManage || saving}
              onClick={() => void guard(handleSave)}
            >
              {form.editingId ? t('tags.button.update') : t('tags.button.create')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
