import { useState } from 'react'
import { AlertTriangle, CheckCircle2, CircleDashed, Pencil, Plus, Trash2 } from 'lucide-react'

import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  useT,
} from '@beecount/ui'
import {
  type AICapabilityBinding,
  type AIConfig,
  type AIProvider,
} from '@beecount/api-client'

import {
  applyDeleteFallback,
  mergeAiConfig,
  pruneStaleSceneBindings,
} from '../../lib/aiConfigMerge'
import {
  type AIProviderTemplate,
  getEffectiveSavedModels,
  isOnDeviceProvider,
  isProviderUnavailable,
  modelSupportsScene,
  resolveProviderTemplate,
} from '../../lib/aiProviderTemplates'

import { ProviderDeleteDialog } from './ProviderDeleteDialog'
import { ProviderEditDialog } from './ProviderEditDialog'
import { ProviderTemplateDialog } from './ProviderTemplateDialog'

interface Props {
  config: Record<string, any> | null | undefined
  saving: boolean
  onSave: (next: AIConfig) => Promise<void> | void
}

export function ProvidersCard({ config, saving, onSave }: Props) {
  const t = useT()
  // 保留原始列表用于写回(避免误删从移动端同步下来的离线/未知服务商条目)
  const rawProviders: AIProvider[] = Array.isArray(config?.providers) ? config!.providers : []
  // Cloud 不展示端侧离线 AI 服务商
  const visibleProviders = rawProviders.filter((p) => !isOnDeviceProvider(p))
  const binding: AICapabilityBinding =
    typeof config?.binding === 'object' && config?.binding ? config.binding : {}

  const [templateOpen, setTemplateOpen] = useState(false)
  const [selectedTemplate, setSelectedTemplate] = useState<AIProviderTemplate | null>(null)
  const [editTarget, setEditTarget] = useState<AIProvider | null>(null)
  const [editOpen, setEditOpen] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<AIProvider | null>(null)

  const openAdd = () => {
    setTemplateOpen(true)
  }

  const handleTemplateSelect = (template: AIProviderTemplate) => {
    setTemplateOpen(false)
    setSelectedTemplate(template)
    setEditTarget(null)
    setEditOpen(true)
  }

  const openEdit = (p: AIProvider) => {
    setSelectedTemplate(null)
    setEditTarget(p)
    setEditOpen(true)
  }

  const openDelete = (p: AIProvider) => {
    if (p.isBuiltIn) return
    setDeleteTarget(p)
  }

  const saveProvider = async (next: AIProvider) => {
    const existingIdx = rawProviders.findIndex((p) => p.id === next.id)
    const nextProviders =
      existingIdx >= 0
        ? rawProviders.map((p, i) => (i === existingIdx ? next : p))
        : [...rawProviders, next]
    const nextBinding = pruneStaleSceneBindings(nextProviders, binding, next.id)
    await onSave(mergeAiConfig(config, { providers: nextProviders, binding: nextBinding }))
    setEditOpen(false)
    setEditTarget(null)
    setSelectedTemplate(null)
  }

  const confirmDelete = async () => {
    if (!deleteTarget) return
    const result = applyDeleteFallback(rawProviders, binding, deleteTarget.id)
    if (!result) {
      setDeleteTarget(null)
      return
    }
    await onSave(mergeAiConfig(config, result))
    setDeleteTarget(null)
  }

  return (
    <>
      <Card className="bc-panel">
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <CardTitle>
            {t('ai.editor.providers.title')} ({visibleProviders.length})
          </CardTitle>
          <Button size="sm" variant="outline" onClick={openAdd} disabled={saving}>
            <Plus className="mr-1 h-3.5 w-3.5" />
            {t('ai.editor.providers.add')}
          </Button>
        </CardHeader>
        <CardContent className="space-y-2">
          {visibleProviders.length === 0 ? (
            <p className="rounded-md border border-dashed border-border/60 px-4 py-6 text-center text-xs text-muted-foreground">
              {t('ai.editor.providers.empty')}
            </p>
          ) : (
            visibleProviders.map((p) => (
              <ProviderRow
                key={p.id}
                provider={p}
                onEdit={() => openEdit(p)}
                onDelete={() => openDelete(p)}
                disabled={saving}
              />
            ))
          )}
        </CardContent>
      </Card>

      <ProviderTemplateDialog
        open={templateOpen}
        onClose={() => setTemplateOpen(false)}
        onSelect={handleTemplateSelect}
      />
      <ProviderEditDialog
        open={editOpen}
        initial={editTarget}
        template={selectedTemplate}
        saving={saving}
        onClose={() => {
          setEditOpen(false)
          setEditTarget(null)
          setSelectedTemplate(null)
        }}
        onSave={saveProvider}
      />
      <ProviderDeleteDialog
        open={deleteTarget !== null}
        target={deleteTarget}
        binding={binding}
        saving={saving}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => void confirmDelete()}
      />
    </>
  )
}

function ProviderRow({
  provider,
  onEdit,
  onDelete,
  disabled,
}: {
  provider: AIProvider
  onEdit: () => void
  onDelete: () => void
  disabled?: boolean
}) {
  const t = useT()
  const template = resolveProviderTemplate(provider)
  const unavailable = isProviderUnavailable(provider)
  const hasKey = (provider.apiKey || '').trim().length > 0
  const models = getEffectiveSavedModels(provider)

  const supportedCaps: string[] = []
  if (models.some((m) => modelSupportsScene(m, 'text'))) {
    supportedCaps.push(t('ai.editor.providers.cap.text') as string)
  }
  if (models.some((m) => modelSupportsScene(m, 'vision'))) {
    supportedCaps.push(t('ai.editor.providers.cap.vision') as string)
  }
  if (models.some((m) => modelSupportsScene(m, 'speech'))) {
    supportedCaps.push(t('ai.editor.providers.cap.speech') as string)
  }

  const glyph = unavailable
    ? '!'
    : template?.glyph || (provider.name?.trim().slice(0, 1).toUpperCase() || '?')
  const swatch = unavailable ? '#FEF3C7' : template?.swatch || '#ECEFF3'
  const tint = unavailable ? '#B45309' : template?.tint || '#596977'
  const displayName = unavailable
    ? (t('ai.providers.legacyUnavailableName') as string)
    : provider.name || '-'

  return (
    <div className="flex items-start justify-between gap-3 rounded-lg border border-border/50 bg-card px-4 py-3">
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <span
          className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-xs font-semibold"
          style={{ backgroundColor: swatch, color: tint }}
        >
          {glyph}
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            {unavailable ? (
              <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
            ) : hasKey ? (
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
            ) : (
              <CircleDashed className="h-3.5 w-3.5 text-muted-foreground" />
            )}
            <span className="truncate text-sm font-semibold">{displayName}</span>
            {provider.isBuiltIn ? (
              <span className="rounded-full border border-border/60 bg-muted px-2 py-0.5 text-[10px] uppercase tracking-wider text-muted-foreground">
                {t('ai.providers.badge.builtin')}
              </span>
            ) : null}
            {unavailable ? (
              <span className="rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                {t('ai.providers.badge.unavailable')}
              </span>
            ) : null}
          </div>
          <p className="mt-1 truncate text-[11px] font-mono text-muted-foreground">
            {hasKey ? maskKey(provider.apiKey) : t('common.unset')}
            {' · '}
            {models.length > 0
              ? `${t('ai.editor.providers.modelCount', { count: models.length })}${
                  supportedCaps.length > 0 ? ` (${supportedCaps.join(' / ')})` : ''
                }`
              : t('ai.editor.providers.noModelsConfigured')}
          </p>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        <Button
          size="icon"
          variant="ghost"
          className="h-7 w-7"
          onClick={onEdit}
          disabled={disabled}
          aria-label={t('ai.editor.providers.edit') as string}
          title={t('ai.editor.providers.edit') as string}
        >
          <Pencil className="h-3.5 w-3.5" />
        </Button>
        {!provider.isBuiltIn ? (
          <Button
            size="icon"
            variant="ghost"
            className="h-7 w-7 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
            onClick={onDelete}
            disabled={disabled}
            aria-label={t('common.delete') as string}
            title={t('common.delete') as string}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        ) : null}
      </div>
    </div>
  )
}

function maskKey(key: string | undefined): string {
  if (!key) return ''
  const s = key.trim()
  if (s.length <= 8) return '•'.repeat(s.length)
  return `${s.slice(0, 4)}•••${s.slice(-4)}`
}
