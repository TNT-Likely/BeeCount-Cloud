import { useEffect, useMemo, useState } from 'react'
import { ChevronRight, Search } from 'lucide-react'

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Input,
  useT,
} from '@beecount/ui'

import {
  AI_PROVIDER_PRESETS,
  CUSTOM_PROVIDER_TEMPLATE,
  type AIProviderTemplate,
  matchesTemplateQuery,
  shortHostFromUrl,
} from '../../lib/aiProviderTemplates'

interface Props {
  open: boolean
  onClose: () => void
  onSelect: (template: AIProviderTemplate) => void
}

/**
 * 服务商模板选择器 —— 展示 9 家国内预设服务商 + 底部自定义服务商入口。
 * 点击仅预填编辑弹窗,不自动保存或修改场景绑定。
 */
export function ProviderTemplateDialog({ open, onClose, onSelect }: Props) {
  const t = useT()
  const [query, setQuery] = useState('')

  useEffect(() => {
    if (!open) setQuery('')
  }, [open])

  const filteredPresets = useMemo(
    () => AI_PROVIDER_PRESETS.filter((tpl) => matchesTemplateQuery(tpl, query)),
    [query],
  )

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

        <div className="flex-1 space-y-3 overflow-y-auto px-6 py-4">
          {filteredPresets.length > 0 ? (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {filteredPresets.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => onSelect(tpl)}
                  className="group flex items-center gap-3 rounded-lg border border-border/60 bg-card px-3 py-2.5 text-left transition hover:border-primary/50 hover:bg-muted/30 focus:outline-none focus:ring-2 focus:ring-ring"
                >
                  <span
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-sm font-semibold"
                    style={{ backgroundColor: tpl.swatch, color: tpl.tint }}
                  >
                    {tpl.glyph}
                  </span>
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
            <span
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-base font-semibold"
              style={{
                backgroundColor: CUSTOM_PROVIDER_TEMPLATE.swatch,
                color: CUSTOM_PROVIDER_TEMPLATE.tint,
              }}
            >
              {CUSTOM_PROVIDER_TEMPLATE.glyph}
            </span>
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
