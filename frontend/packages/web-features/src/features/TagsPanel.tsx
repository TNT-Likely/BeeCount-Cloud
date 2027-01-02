import { useId, useMemo, useState, type ChangeEvent } from 'react'
import { ArrowDown, ArrowUp, Check, Ellipsis, Merge, Pencil, Repeat2, Search, Star, Tag, Trash2 } from 'lucide-react'

import {
  Button,
  Card,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  EmptyState,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  cn,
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
  busy?: boolean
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

function TagMetrics({ stats }: { stats: NonNullable<TagsPanelProps['statsById']>[string] }) {
  const t = useT()
  return (
    <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg border border-border/40 bg-background/40 px-3 py-2 font-mono text-xs font-semibold tabular-nums">
      <span className="flex min-w-0 items-center gap-1.5 text-expense brightness-[0.7] dark:brightness-110">
        <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" />
        <span className="sr-only">{t('ledgers.col.expense')}</span>
        <span className="break-all">− {formatAmount(stats.expense)}</span>
      </span>
      <span className="flex min-w-0 items-center gap-1.5 text-income brightness-[0.7] dark:brightness-110">
        <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" />
        <span className="sr-only">{t('ledgers.col.income')}</span>
        <span className="break-all">+ {formatAmount(stats.income)}</span>
      </span>
    </div>
  )
}

const formatAmount = new Intl.NumberFormat('zh-CN', {
  minimumFractionDigits: 2, maximumFractionDigits: 2,
}).format

export function TagsPanel({
  form,
  rows,
  canManage,
  busy = false,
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
  const nameId = useId()
  const [open, setOpen] = useState(false)
  const [duplicateError, setDuplicateError] = useState<string | null>(null)
  // #450 同款:保存请求返回前的连点会重复创建 —— 单飞守卫 + 按钮禁用。
  const { saving, guard } = useSingleFlight()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('all')
  const [sort, setSort] = useState('custom')
  const count = (tag: ReadTag) => statsById?.[tag.id]?.count ?? 0
  const unused = (tag: ReadTag) => !count(tag) && !tag.rule_count
  const keyword = query.trim().toLocaleLowerCase()
  const visible = rows.filter(row => row.name.toLocaleLowerCase().includes(keyword) &&
    (filter === 'all' || (filter === 'pinned' && row.pinned) || (filter === 'rules' && row.rule_count) ||
      (filter === 'unused' && unused(row))))
    .sort((a,b) => {
      if (sort === 'name') return a.name.localeCompare(b.name)
      if (sort === 'count') return count(b) - count(a)
      if (sort === 'recent') return (b.last_used ?? '').localeCompare(a.last_used ?? '')
      return Number(!!b.pinned) - Number(!!a.pinned) || (a.sort_order ?? 0) - (b.sort_order ?? 0)
    })
  const ordered = filter === 'all' && !keyword && sort === 'custom'
  const move = (index: number, by: number) => {
    const ids = visible.map(row => row.id)
    ids.splice(index + by, 0, ...ids.splice(index,1))
    onOrder?.(ids)
  }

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
      <div className="mb-4 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
        <div className="relative col-span-2 min-w-32 flex-1">
          <Search aria-hidden className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
          <Input
            type="search"
            aria-label={t('tags.search')}
            placeholder={t('tags.search')}
            className="rounded-xl bg-card pl-9"
            value={query}
            onChange={event => setQuery(event.target.value)}
          />
        </div>
        <Select value={filter} onValueChange={setFilter}>
          <SelectTrigger aria-label={t('tags.filter')} className="min-w-0 gap-2 rounded-xl bg-card sm:w-auto sm:min-w-24 [&>span]:truncate">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {['all', 'pinned', 'rules', 'unused'].map(key => (
              <SelectItem key={key} value={key}>{t(`tags.${key}`)}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={sort} onValueChange={setSort}>
          <SelectTrigger aria-label={t('tags.sort')} className="min-w-0 gap-2 rounded-xl bg-card sm:w-auto sm:min-w-28 [&>span]:truncate">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {['custom', 'count', 'recent', 'name'].map(key => (
              <SelectItem key={key} value={key}>{t(`tags.${key}`)}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        {canManage && onClean && (
          <Button
            variant="outline"
            className="h-auto min-h-10 whitespace-normal rounded-xl bg-card px-3"
            disabled={busy || !visible.some(unused)}
            onClick={() => onClean(visible.filter(unused))}
          >
            {t('tags.clean')}
          </Button>
        )}
        {onCreate && canManage && (
          <Button className="h-auto min-h-10 whitespace-normal rounded-xl px-3" disabled={busy} onClick={startCreate}>
            {t('tags.button.create')}
          </Button>
        )}
      </div>
      {rows.length === 0 ? (
        <EmptyState
          icon={<Tag aria-hidden size={28} />}
          title={t('tags.empty.title')}
          description={t('tags.empty.desc')}
          action={
            onCreate && canManage ? (
              <Button disabled={busy} onClick={startCreate}>{t('tags.button.create')}</Button>
            ) : undefined
          }
        />
      ) : !visible.length ? (
        <p className="p-5 text-center text-muted-foreground">{t('tags.noResult')}</p>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {visible.map((row, index) => {
            const stats = statsById?.[row.id]
            const color = row.color || '#94a3b8'
            return (
              <Card
                key={row.id}
                className={cn(
                  'relative min-w-0 overflow-hidden rounded-2xl border-border/50 p-4 !shadow-none sm:p-5',
                  onClickTag && 'transition hover:border-border hover:!shadow-lg motion-safe:hover:-translate-y-0.5'
                )}
                style={{
                  backgroundImage: `radial-gradient(ellipse 60% 125% at 97% 0%, ${color}1a, transparent 85%), linear-gradient(to top, ${color}0a, transparent 50%)`,
                }}
              >
                <div className="flex items-center gap-2">
                  <span
                    aria-hidden
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-base font-bold shadow-sm"
                    style={{ backgroundColor: color, color: tagTextColorOn(color) }}
                  >
                    #
                  </span>
                  {/* 名称按钮的点击范围铺满卡片。置顶和菜单独立聚焦，不嵌套交互元素。 */}
                  {onClickTag ? (
                    <Button
                      type="button"
                      variant="ghost"
                      title={row.name}
                      className="h-auto min-w-0 flex-1 justify-start p-0 text-base font-semibold after:absolute after:inset-0 after:rounded-2xl hover:bg-transparent"
                      onClick={() => onClickTag(row)}
                    >
                      <span className="truncate">{row.name}</span>
                    </Button>
                  ) : (
                    <span className="flex-1 truncate text-base font-semibold" title={row.name}>{row.name}</span>
                  )}
                  {canManage && (
                    <div className="relative flex shrink-0 items-center gap-0.5">
                      {onPin && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 rounded-lg text-muted-foreground aria-pressed:text-amber-500"
                          disabled={busy}
                          aria-pressed={!!row.pinned}
                          aria-label={`${t('tags.pinned')} ${row.name}`}
                          onClick={() => onPin(row)}
                        >
                          <Star aria-hidden size={16} fill={row.pinned ? 'currentColor' : 'none'} />
                        </Button>
                      )}
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild disabled={busy}>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8 rounded-lg text-muted-foreground data-[state=open]:bg-muted"
                            aria-label={`${t('tags.more')} ${row.name}`}
                          >
                            <Ellipsis aria-hidden size={18} />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="min-w-36 rounded-xl [&_[role=menuitem]]:gap-2 [&_[role=menuitem]]:rounded-lg [&_[role=menuitem]]:py-2">
                          <DropdownMenuItem onSelect={() => startEdit(row)}>
                            <Pencil size={16} aria-hidden />{t('common.edit')}
                          </DropdownMenuItem>
                          {onMerge && rows.length > 1 && (
                            <DropdownMenuItem onSelect={() => onMerge(row)}>
                              <Merge size={16} aria-hidden />{t('tags.merge')}
                            </DropdownMenuItem>
                          )}
                          {ordered && onOrder && [-1, 1].map(by => {
                            const next = visible[index + by]
                            const Icon = by < 0 ? ArrowUp : ArrowDown
                            return (
                              <DropdownMenuItem
                                key={by}
                                disabled={!next || !!next.pinned !== !!row.pinned}
                                onSelect={() => move(index, by)}
                              >
                                <Icon size={16} aria-hidden />{t(by < 0 ? 'tags.up' : 'tags.down')}
                              </DropdownMenuItem>
                            )
                          })}
                          {onDelete && (
                            <>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem className="text-destructive focus:bg-destructive/10 focus:text-destructive" onSelect={() => onDelete(row)}>
                                <Trash2 size={16} aria-hidden />{t('common.delete')}
                              </DropdownMenuItem>
                            </>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  )}
                </div>
                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>
                    <span className="mr-1.5 font-mono text-2xl font-bold tabular-nums text-foreground">{count(row)}</span>
                    {t('tags.count.unit')}
                  </span>
                  {!!row.rule_count && (
                    <span className="inline-flex items-center gap-1">
                      <Repeat2 aria-hidden size={14} />{t('tags.rules')} {row.rule_count}
                    </span>
                  )}
                </div>
                {stats && <TagMetrics stats={stats} />}
                {showCreatorColumn && (
                  <div className="mt-3 truncate text-xs text-muted-foreground">
                    {row.created_by_email || row.created_by_user_id || '–'}
                  </div>
                )}
              </Card>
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
              <Label htmlFor={nameId}>{t('tags.table.name')}</Label>
              <Input
                id={nameId}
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
                    <Button
                      key={hex}
                      size="icon"
                      variant="ghost"
                      aria-pressed={isSelected}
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
                      {isSelected && <Check aria-hidden size={16} color={checkColor} strokeWidth={3} />}
                    </Button>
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
              disabled={!canManage || busy || saving}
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
