import { useMemo } from 'react'
import { Sparkles } from 'lucide-react'

import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  useT,
} from '@beecount/ui'
import type {
  AIConfig,
  AIThinkingEffort,
  AIThinkingMode,
  AIThinkingSettings,
} from '@beecount/api-client'

import { useWebConfig } from '../../context/WebConfigContext'
import { mergeAiConfig } from '../../lib/aiConfigMerge'
import {
  inferThinkingControl,
  resolveActiveSceneSelection,
} from '../../lib/aiProviderTemplates'

interface Props {
  config: Record<string, any> | null | undefined
  saving: boolean
  onSave: (next: AIConfig) => Promise<void> | void
}

const CHAT_MODES: { value: AIThinkingMode; labelKey: string }[] = [
  { value: 'off', labelKey: 'ai.thinking.mode.off' },
  { value: 'followModel', labelKey: 'ai.thinking.mode.followModel' },
  { value: 'on', labelKey: 'ai.thinking.mode.on' },
]

const BOOKKEEPING_MODES: { value: AIThinkingMode; labelKey: string }[] = [
  { value: 'off', labelKey: 'ai.thinking.mode.offRecommended' },
  { value: 'followModel', labelKey: 'ai.thinking.mode.followModel' },
  { value: 'on', labelKey: 'ai.thinking.mode.on' },
]

const ALL_EFFORTS: { value: AIThinkingEffort; labelKey: string }[] = [
  { value: 'low', labelKey: 'ai.thinking.effort.low' },
  { value: 'high', labelKey: 'ai.thinking.effort.high' },
  { value: 'max', labelKey: 'ai.thinking.effort.max' },
]

export function ThinkingSettingsCard({ config, saving, onSave }: Props) {
  const t = useT()
  const { aiDomesticOnly } = useWebConfig()

  const activeChat = useMemo(
    () => resolveActiveSceneSelection(config, 'chat', aiDomesticOnly),
    [config, aiDomesticOnly],
  )
  const inferred = useMemo(
    () =>
      activeChat
        ? inferThinkingControl(activeChat.provider, activeChat.modelId)
        : { control: 'unsupported' as const, efforts: [] as AIThinkingEffort[] },
    [activeChat],
  )

  const thinking: AIThinkingSettings =
    config?.thinking && typeof config.thinking === 'object' ? config.thinking : {}

  const chatMode: AIThinkingMode = thinking.thinkingMode ?? 'followModel'
  const effort: AIThinkingEffort = thinking.thinkingEffort ?? 'high'
  const bookkeepingMode: AIThinkingMode = thinking.bookkeepingThinkingMode ?? 'off'

  const updateThinking = async (patch: Partial<AIThinkingSettings>) => {
    await onSave(mergeAiConfig(config, { thinking: patch }))
  }

  const capabilityBadgeText = (() => {
    switch (inferred.control) {
      case 'toggle':
        return t('ai.thinking.capability.toggle')
      case 'effortLevels':
        return t('ai.thinking.capability.effortLevels')
      case 'fixedOn':
        return t('ai.thinking.capability.fixedOn')
      default:
        return t('ai.thinking.capability.unsupported')
    }
  })()

  const showEffortSelector =
    chatMode === 'on' && inferred.control === 'effortLevels'
  const availableEfforts =
    inferred.efforts.length > 0
      ? ALL_EFFORTS.filter((e) => inferred.efforts.includes(e.value))
      : ALL_EFFORTS

  return (
    <Card className="bc-panel">
      <CardHeader>
        <CardTitle className="flex items-center gap-1.5">
          <Sparkles className="h-4 w-4 text-primary" />
          {t('ai.thinking.title')}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* 当前对话模型及思考支持状态 */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 bg-muted/15 px-3 py-2 text-xs">
          <span className="text-muted-foreground">
            {activeChat
              ? t('ai.thinking.activeModel', {
                  provider: activeChat.provider.name,
                  model: activeChat.modelEntry?.displayName || activeChat.modelId,
                })
              : t('ai.thinking.noActiveModel')}
          </span>
          {activeChat ? (
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                inferred.control === 'toggle' || inferred.control === 'effortLevels'
                  ? 'bg-primary/15 text-primary'
                  : inferred.control === 'fixedOn'
                    ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                    : 'bg-muted text-muted-foreground'
              }`}
            >
              {capabilityBadgeText}
            </span>
          ) : null}
        </div>

        {/* 对话思考模式 */}
        <div className="space-y-2">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <span className="text-sm font-medium">{t('ai.thinking.chatMode.label')}</span>
            <SegmentedButtons
              options={CHAT_MODES.map((m) => ({ value: m.value, label: t(m.labelKey) as string }))}
              value={chatMode}
              disabled={saving}
              onChange={(v) => void updateThinking({ thinkingMode: v })}
            />
          </div>
          {activeChat && inferred.control === 'fixedOn' ? (
            <p className="text-[11px] text-muted-foreground">
              {t('ai.thinking.chatMode.fixedOnHint')}
            </p>
          ) : activeChat &&
            (inferred.control === 'unsupported' || inferred.control === 'unknown') ? (
            <p className="text-[11px] text-muted-foreground">
              {t('ai.thinking.chatMode.unsupportedHint')}
            </p>
          ) : null}
        </div>

        {/* 思考强度(仅 effortLevels + on 显示) */}
        {showEffortSelector ? (
          <div className="flex flex-col gap-2 rounded-md border border-border/50 bg-muted/10 px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
            <span className="text-xs font-medium text-muted-foreground">
              {t('ai.thinking.effort.label')}
            </span>
            <SegmentedButtons
              options={availableEfforts.map((e) => ({
                value: e.value,
                label: t(e.labelKey) as string,
              }))}
              value={effort}
              disabled={saving}
              onChange={(v) => void updateThinking({ thinkingEffort: v })}
            />
          </div>
        ) : null}

        {/* 记账思考模式 */}
        <div className="space-y-1.5 border-t border-border/50 pt-3">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <span className="text-sm font-medium">{t('ai.thinking.bookkeepingMode.label')}</span>
            <SegmentedButtons
              options={BOOKKEEPING_MODES.map((m) => ({
                value: m.value,
                label: t(m.labelKey) as string,
              }))}
              value={bookkeepingMode}
              disabled={saving}
              onChange={(v) => void updateThinking({ bookkeepingThinkingMode: v })}
            />
          </div>
          <p className="text-[11px] text-muted-foreground">
            {t('ai.thinking.bookkeepingMode.desc')}
          </p>
        </div>
      </CardContent>
    </Card>
  )
}

function SegmentedButtons<T extends string>({
  options,
  value,
  disabled,
  onChange,
}: {
  options: { value: T; label: string }[]
  value: T
  disabled?: boolean
  onChange: (value: T) => void
}) {
  return (
    <div className="inline-flex rounded-lg border border-border/60 bg-muted/30 p-0.5">
      {options.map((opt) => {
        const active = opt.value === value
        return (
          <button
            key={opt.value}
            type="button"
            disabled={disabled}
            onClick={() => !active && onChange(opt.value)}
            className={`rounded-md px-2.5 py-1 text-xs font-medium transition disabled:opacity-50 ${
              active
                ? 'bg-card text-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            {opt.label}
          </button>
        )
      })}
    </div>
  )
}
