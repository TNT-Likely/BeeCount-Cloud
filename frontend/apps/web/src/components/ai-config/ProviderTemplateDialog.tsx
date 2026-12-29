import { useEffect, useMemo, useState } from 'react'
import { ChevronRight, Search } from 'lucide-react'

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Input,
  useLocale,
  useT,
} from '@beecount/ui'

import { useWebConfig } from '../../context/WebConfigContext'
import {
  CUSTOM_PROVIDER_TEMPLATE,
  DOMESTIC_PROVIDER_TEMPLATES,
  INTERNATIONAL_PROVIDER_TEMPLATES,
  type AIProviderTemplate,
  matchesTemplateQuery,
  shortHostFromUrl,
} from '../../lib/aiProviderTemplates'

import { ProviderLogo } from './ProviderLogo'

interface Props {
  open: boolean
  onClose: () => void
  onSelect: (template: AIProviderTemplate) => void
}

/**
 * 服务商模板选择器 —— 按国内 / 国际分组展示主流预设服务商 + 底部自定义服务商入口。
 * 中文界面默认国内在前，英文界面默认国际在前；AI_DOMESTIC_ONLY=true 时仅展示国内组 + 自定义入口。
 * 点击仅预填编辑弹窗,不自动保存或修改场景绑定。
 */
export function ProviderTemplateDialog({ open, onClose, onSelect }: Props) {
  const t = useT()
  const { locale } = useLocale()
  const { aiDomesticOnly } = useWebConfig()
  const [query, setQuery] = useState('')

  useEffect(() => {
    if (!open) setQuery('')
  }, [open])

  const groups = useMemo(() => {
    const domestic = DOMESTIC_PROVIDER_TEMPLATES.filter((tpl) =>
      matchesTemplateQuery(tpl, query),
    )
    const international = aiDomesticOnly
      ? []
      : INTERNATIONAL_PROVIDER_TEMPLATES.filter((tpl) =>
          matchesTemplateQuery(tpl, query),
        )

    const isZh = locale.startsWith('zh')
    const ordered: Array<{
      id: 'domestic' | 'international'
      labelKey: string
      items: AIProviderTemplate[]
    }> = isZh
      ? [
          {
            id: 'domestic',
            labelKey: 'ai.editor.providers.template.group.domestic',
            items: domestic,
          },
          {
            id: 'international',
            labelKey: 'ai.editor.providers.template.group.international',
            items: international,
          },
        ]
      : [
          {
            id: 'international',
            labelKey: 'ai.editor.providers.template.group.international',
            items: international,
          },
          {
            id: 'domestic',
            labelKey: 'ai.editor.providers.template.group.domestic',
            items: domestic,
          },
        ]

    return ordered.filter((g) => g.items.length > 0)
  }, [query, aiDomesticOnly, locale])

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="flex max-h-[85vh] max-w-xl flex-col gap-0 p-0">
        <DialogHeader className="border-b border-border/60 px-6 py-4">
          <DialogTitle className="text-base">
            {t('ai.editor.providers.template.title')}
          </DialogTitle>
        </DialogHeader>

        <div className="border-b border-border/40 px-6 py-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('ai.editor.providers.template.searchPlaceholder') as string}
              className="h-9 pl-8 text-xs"
              autoFocus
            />
          </div>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-6 py-4">
          {groups.length > 0 ? (
            groups.map((group) => (
              <div key={group.id} className="space-y-2">
                <div className="flex items-center justify-between px-0.5">
                  <span className="text-[11px] font-medium text-muted-foreground">
                    {t(group.labelKey)}
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {group.items.map((tpl) => (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => onSelect(tpl)}
                      className="group flex items-center gap-3 rounded-lg border border-border/60 bg-card px-3 py-2.5 text-left transition hover:border-primary/50 hover:bg-muted/30 focus:outline-none focus:ring-2 focus:ring-ring"
                    >
                      <ProviderLogo template={tpl} size="lg" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-sm font-semibold text-foreground">
                            {tpl.name}
                          </span>
                          {tpl.discoveryStyle === 'endpointIdOrModels' ? (
                            <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                              {t('ai.editor.providers.template.endpointHint')}
                            </span>
                          ) : null}
                        </div>
                        <p className="truncate text-[11px] text-muted-foreground">
                          {tpl.subtitle}
                        </p>
                        <p className="truncate font-mono text-[10px] text-muted-foreground/80">
                          {shortHostFromUrl(tpl.baseUrl)}
                        </p>
                      </div>
                      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground/60 transition group-hover:translate-x-0.5 group-hover:text-foreground" />
                    </button>
                  ))}
                </div>
              </div>
            ))
          ) : (
            <p className="rounded-md border border-dashed border-border/60 px-4 py-6 text-center text-xs text-muted-foreground">
              {t('ai.editor.providers.template.empty')}
            </p>
          )}

          {/* 底部通栏:自定义服务商 */}
          <button
            type="button"
            onClick={() => onSelect(CUSTOM_PROVIDER_TEMPLATE)}
            className="group flex w-full items-center gap-3 rounded-lg border border-dashed border-border/70 bg-muted/20 px-3.5 py-3 text-left transition hover:border-primary/50 hover:bg-muted/40 focus:outline-none focus:ring-2 focus:ring-ring"
          >
            <ProviderLogo template={CUSTOM_PROVIDER_TEMPLATE} size="lg" />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold text-foreground">
                {t('ai.editor.providers.template.customTitle')}
              </div>
              <p className="text-[11px] text-muted-foreground">
                {t('ai.editor.providers.template.customSubtitle')}
              </p>
            </div>
            <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground/60 transition group-hover:translate-x-0.5 group-hover:text-foreground" />
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
