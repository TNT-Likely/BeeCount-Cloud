import { useEffect, useMemo, useRef, useState } from 'react'

import type { WorkspaceCategory } from '@beecount/api-client'

import { CategoryIcon } from './CategoryIcon'
import { categoryParent, groupCategories } from '../lib/categoryHierarchy'

type CategorySelectorKind = 'expense' | 'income'

type CategorySelectorProps = {
  /** 分类类型,只有 expense / income 让选(transfer 是虚拟分类不参与选择)。 */
  kind: CategorySelectorKind
  /** 全量分类列表(workspace dedup 后),通常从 fetchWorkspaceCategories 拿。
   *  组件内部按 kind 过滤 + 稳定父分类 ID 分组,父级展示在网格,点开后子级
   *  在父行下方原地展开。 */
  rows: readonly WorkspaceCategory[]
  /** 选中的分类 syncId(可选)。会高亮 + 自动展开父级 + 滚动到视口。 */
  selectedId?: string | null
  /** 自定义图标 cloud 文件预览 URL 表(从 useAttachmentCache 拿)。没传则
   *  custom 类型分类显示 sync 兜底字形。 */
  iconPreviewUrlByFileId?: Record<string, string>
  /** 选定回调。hasChildren=true 表示命中的是带子分类的一级父分类，供弹窗模式决定是否停留确认。 */
  onSelect: (category: WorkspaceCategory, meta?: { hasChildren: boolean }) => void
  /** 没有任何分类时显示的占位文案。 */
  emptyText?: string
  /** 网格列数,默认 4。windows 大点的可传 6/8 摆得密一些。 */
  columns?: number
  className?: string
}

/**
 * 通用分类选择器 —— 方案 1 交互模型（对齐 app `recording_category_section`）:
 *   - kind 切支出 / 收入,只展示对应方向的分类
 *   - 顶级分类按 4(默认)列网格平铺
 *   - 父级有子分类:
 *     - 首次点击(或从子类点回):立即选中该父分类(onSelect(top, { hasChildren: true }))并展开子级托盘
 *     - 已选中且已展开时再次点击:折叠子级托盘,保持选中该父分类
 *   - 父级无子分类:点击直接 onSelect(top, { hasChildren: false }),同时折叠任何已展开的父级
 *   - 子级:点击直接 onSelect(child, { hasChildren: false })
 *   - 选中态用主题色 ring 高亮;编辑已有父分类交易初始进入时高亮但默认折叠
 *   - 父级带子分类的右下角有"…"小徽章作为视觉提示
 */
export function CategorySelector({
  kind,
  rows,
  selectedId,
  iconPreviewUrlByFileId,
  onSelect,
  emptyText,
  columns = 4,
  className,
}: CategorySelectorProps) {
  // 内部展开状态 —— 只有点击的父级允许同时展开 1 个,跟 mobile 一致。
  const [expandedParentId, setExpandedParentId] = useState<string | null>(null)

  // 选中的分类如果是 level=2,自动展开它的父级;若选中的是一级父分类则保持当前
  // 展开状态(外部回显时默认折叠,内部点击父分类时保持展开)。切换 kind 时重置展开态。
  const lastSelectedRef = useRef<string | null | undefined>(null)
  const lastKindRef = useRef<CategorySelectorKind>(kind)

  const { topLevels, childrenByParent } = useMemo(() => {
    const inKind = rows.filter((row) => row.kind === kind)
    const { topLevels: tops, childrenByParent: children } = groupCategories(inKind)
    const sorter = (a: WorkspaceCategory, b: WorkspaceCategory) =>
      (a.sort_order ?? 0) - (b.sort_order ?? 0) ||
      (a.name || '').localeCompare(b.name || '')
    tops.sort(sorter)
    for (const k of Object.keys(children)) children[k].sort(sorter)
    return { topLevels: tops, childrenByParent: children }
  }, [rows, kind])

  // 找到 selectedId 对应的行,用来决定是否要自动展开父级
  const selectedRow = useMemo(
    () => (selectedId ? rows.find((r) => r.id === selectedId) : null),
    [rows, selectedId]
  )

  useEffect(() => {
    const kindChanged = lastKindRef.current !== kind
    if (kindChanged) {
      lastKindRef.current = kind
      if (selectedRow && selectedRow.kind === kind) {
        const parentRow = categoryParent(selectedRow, rows)
        setExpandedParentId(parentRow?.id ?? null)
      } else {
        setExpandedParentId(null)
      }
      lastSelectedRef.current = selectedId
      return
    }
    if (lastSelectedRef.current === selectedId) return
    lastSelectedRef.current = selectedId
    if (!selectedRow) return
    if (selectedRow.kind !== kind) return
    const parentRow = categoryParent(selectedRow, rows)
    if (parentRow?.id) setExpandedParentId(parentRow.id)
  }, [selectedRow, selectedId, rows, kind])

  if (topLevels.length === 0) {
    return (
      <div className={`py-8 text-center text-sm text-muted-foreground ${className || ''}`.trim()}>
        {emptyText ?? '暂无分类'}
      </div>
    )
  }

  // 把 topLevels 切成 columns 列一组的"行",每行检查是否有展开,有则在行下
  // 紧跟一个 sub-grid 容器(跟 mobile 同样的"原地展开"视觉)。
  const rowsOfTops: WorkspaceCategory[][] = []
  for (let i = 0; i < topLevels.length; i += columns) {
    rowsOfTops.push(topLevels.slice(i, i + columns))
  }

  // CSS grid template:用 `--cols` CSS 变量驱动 grid-template-columns,避免 tailwind
  // 任意值生成器在生产构建时不被 purge 误删。
  const gridStyle = { ['--cols' as string]: String(columns) }
  const gridClass =
    'grid gap-3 [grid-template-columns:repeat(var(--cols),minmax(0,1fr))]'

  const handleParentTap = (top: WorkspaceCategory) => {
    const childList = childrenByParent[top.id]
    const hasChildren = (childList?.length ?? 0) > 0
    if (hasChildren) {
      if (selectedId === top.id && expandedParentId === top.id) {
        // 已选中该父分类且托盘已展开：再次点击收起托盘，保持选中该父分类
        setExpandedParentId(null)
        return
      }
      setExpandedParentId(top.id)
      onSelect(top, { hasChildren: true })
    } else {
      // 父无子 → 直接选;同时折叠任何已展开的父级,跟 app 行为对齐
      setExpandedParentId(null)
      onSelect(top, { hasChildren: false })
    }
  }

  return (
    <div className={`space-y-3 ${className || ''}`.trim()}>
      {rowsOfTops.map((row, rowIdx) => {
        const expandedInRow = row.find((c) => c.id === expandedParentId)
        const expandedChildren = expandedInRow
          ? childrenByParent[expandedInRow.id] ?? []
          : []

        return (
          <div key={`row-${rowIdx}`} className="space-y-3">
            <div className={gridClass} style={gridStyle}>
              {row.map((top) => {
                const childList = childrenByParent[top.id]
                const hasChildren = (childList?.length ?? 0) > 0
                const isExpanded = expandedParentId === top.id
                const isSelected = selectedId === top.id
                return (
                  <CategoryCell
                    key={top.id}
                    category={top}
                    iconPreviewUrlByFileId={iconPreviewUrlByFileId}
                    selected={isSelected}
                    expanded={isExpanded}
                    hasChildren={hasChildren}
                    onTap={() => handleParentTap(top)}
                  />
                )
              })}
            </div>

            {/* 行内有展开父级 → 紧跟一个子级容器。用 muted 浅卡片框起来,跟
                "页面背景色"和"父级网格"区分开,视觉上明确从属关系。 */}
            {expandedInRow && expandedChildren.length > 0 ? (
              <div
                className="rounded-xl border border-border/50 bg-muted/30 p-3 ring-1 ring-primary/15"
                style={{
                  // 让子容器与父级 cell 视觉对齐,左侧不要硬贴边
                }}
              >
                <div className={gridClass} style={gridStyle}>
                  {expandedChildren.map((child) => {
                    const isSelected = selectedId === child.id
                    return (
                      <CategoryCell
                        key={child.id}
                        category={child}
                        iconPreviewUrlByFileId={iconPreviewUrlByFileId}
                        selected={isSelected}
                        compact
                        onTap={() => onSelect(child, { hasChildren: false })}
                      />
                    )
                  })}
                </div>
              </div>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}

/**
 * 单个分类格子。父级 / 子级 / 选中态共用,差异靠 `compact` + `selected` 切换。
 * `hasChildren` 控制右下角小三点徽章。
 */
function CategoryCell({
  category,
  iconPreviewUrlByFileId,
  selected,
  expanded,
  hasChildren,
  compact,
  onTap,
}: {
  category: WorkspaceCategory
  iconPreviewUrlByFileId?: Record<string, string>
  selected: boolean
  expanded?: boolean
  hasChildren?: boolean
  compact?: boolean
  onTap: () => void
}) {
  const iconSize = compact ? 22 : 26
  const circleSize = compact ? 'h-12 w-12' : 'h-14 w-14'
  const labelSize = compact ? 'text-[11px]' : 'text-xs'

  return (
    <button
      type="button"
      onClick={onTap}
      className="group flex flex-col items-center gap-1.5 outline-none"
      aria-pressed={selected}
      aria-expanded={hasChildren && !compact ? expanded : undefined}
    >
      <div className="relative">
        <div
          className={`flex ${circleSize} items-center justify-center rounded-full transition-all ${
            selected
              ? 'bg-primary/15 text-primary ring-2 ring-primary/60'
              : 'bg-muted/60 text-foreground group-hover:bg-accent/60'
          } ${expanded ? 'ring-1 ring-primary/40' : ''}`}
        >
          <CategoryIcon
            icon={category.icon}
            iconType={category.icon_type}
            iconCloudFileId={category.icon_cloud_file_id}
            iconPreviewUrlByFileId={iconPreviewUrlByFileId}
            size={iconSize}
          />
        </div>

        {/* 父级带子分类的右下角"…"徽章 —— 跟 app category_selector 一致的视觉
            提示:点击会展开。compact(子级)不显示。 */}
        {hasChildren && !compact ? (
          <span
            aria-hidden
            className={`absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full border-2 border-background text-[10px] leading-none ${
              selected ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'
            }`}
          >
            ⋯
          </span>
        ) : null}
      </div>

      <span
        className={`max-w-full truncate ${labelSize} ${
          selected ? 'font-medium text-primary' : 'text-foreground'
        }`}
        title={category.name}
      >
        {category.name}
      </span>
    </button>
  )
}
