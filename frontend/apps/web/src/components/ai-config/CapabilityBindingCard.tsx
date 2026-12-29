import { useMemo } from 'react'
import { AlertTriangle } from 'lucide-react'

import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  useT,
} from '@beecount/ui'
import type {
  AICapabilityBinding,
  AIConfig,
  AIModelEntry,
  AIProvider,
} from '@beecount/api-client'

import { useWebConfig } from '../../context/WebConfigContext'
import { mergeAiConfig } from '../../lib/aiConfigMerge'
import {
  type AIScene,
  getEffectiveSavedModels,
  isModelAllowed,
  isOnDeviceProvider,
  isProviderUnavailable,
  modelSupportsScene,
  resolveActiveSceneSelection,
} from '../../lib/aiProviderTemplates'

import { ProviderLogo } from './ProviderLogo'

interface Props {
  config: Record<string, any> | null | undefined
  saving: boolean
  onSave: (next: AIConfig) => Promise<void> | void
}

type SceneOption = {
  value: string
  provider: AIProvider
  model: AIModelEntry
  hasKey: boolean
}

const SCENES: {
  scene: AIScene
  providerKey: 'chatProviderId' | 'textProviderId' | 'visionProviderId' | 'speechProviderId'
  modelKey: 'chatModelId' | 'textModelId' | 'visionModelId' | 'speechModelId'
  labelKey: string
}[] = [
  { scene: 'chat', providerKey: 'chatProviderId', modelKey: 'chatModelId', labelKey: 'ai.binding.chat' },
  { scene: 'text', providerKey: 'textProviderId', modelKey: 'textModelId', labelKey: 'ai.binding.text' },
  { scene: 'vision', providerKey: 'visionProviderId', modelKey: 'visionModelId', labelKey: 'ai.binding.vision' },
  { scene: 'speech', providerKey: 'speechProviderId', modelKey: 'speechModelId', labelKey: 'ai.binding.speech' },
]

function encodeSelection(providerId: string, modelId: string): string {
  return `${providerId}::${modelId}`
}

function decodeSelection(value: string): { providerId: string; modelId: string } | null {
  const sep = value.indexOf('::')
  if (sep <= 0) return null
  return {
    providerId: value.slice(0, sep),
    modelId: value.slice(sep + 2),
  }
}

export function CapabilityBindingCard({ config, saving, onSave }: Props) {
  const t = useT()
  const { aiDomesticOnly } = useWebConfig()
  const allProviders: AIProvider[] = Array.isArray(config?.providers) ? config!.providers : []
  const binding: AICapabilityBinding =
    typeof config?.binding === 'object' && config?.binding ? config.binding : {}

  const cloudProviders = useMemo(
    () =>
      allProviders.filter(
        (p) => !isOnDeviceProvider(p) && !isProviderUnavailable(p, aiDomesticOnly),
      ),
    [allProviders, aiDomesticOnly],
  )

  const optionsByScene = useMemo(() => {
    const map: Record<AIScene, SceneOption[]> = {
      chat: [],
      text: [],
      vision: [],
      speech: [],
    }
    for (const { scene } of SCENES) {
      const list: SceneOption[] = []
      for (const provider of cloudProviders) {
        const hasKey = Boolean(provider.apiKey?.trim())
        const models = getEffectiveSavedModels(provider).filter(
          (m) =>
            isModelAllowed(m.id, m.displayName, aiDomesticOnly) &&
            modelSupportsScene(m, scene),
        )
        for (const model of models) {
          list.push({
            value: encodeSelection(provider.id, model.id),
            provider,
            model,
            hasKey,
          })
        }
      }
      map[scene] = list
    }
    return map
  }, [cloudProviders, aiDomesticOnly])

  const handleChange = async (scene: AIScene, encoded: string) => {
    const parsed = decodeSelection(encoded)
    if (!parsed) return
    const meta = SCENES.find((s) => s.scene === scene)!
    const nextBinding: AICapabilityBinding = {
      ...binding,
      [meta.providerKey]: parsed.providerId,
      [meta.modelKey]: parsed.modelId,
    }
    // 若用户修改「文字记账」而「AI 聊天」此前从未显式设置(沿用旧版 text 回退),
    // 把旧的 chat 生效选择显式固化,保持两个场景独立互不干扰。
    if (scene === 'text' && !binding.chatProviderId) {
      const prevChat = resolveActiveSceneSelection(config, 'chat', aiDomesticOnly)
      if (prevChat) {
        nextBinding.chatProviderId = prevChat.provider.id
        nextBinding.chatModelId = prevChat.modelId
      }
    }
    await onSave(mergeAiConfig(config, { binding: nextBinding }))
  }

  return (
    <Card className="bc-panel">
      <CardHeader>
        <CardTitle>{t('ai.editor.binding.title')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        {SCENES.map(({ scene, providerKey, labelKey }) => {
          const options = optionsByScene[scene]
          const resolved = resolveActiveSceneSelection(config, scene, aiDomesticOnly)
          const rawBoundProviderId =
            scene === 'chat'
              ? binding.chatProviderId || binding.textProviderId
              : binding[providerKey]
          const rawBoundProvider = rawBoundProviderId
            ? allProviders.find((p) => p.id === rawBoundProviderId)
            : null
          const isBoundUnavailable = Boolean(
            rawBoundProvider && isProviderUnavailable(rawBoundProvider, aiDomesticOnly),
          )

          const currentValue =
            resolved && options.some((o) => o.value === encodeSelection(resolved.provider.id, resolved.modelId))
              ? encodeSelection(resolved.provider.id, resolved.modelId)
              : ''
          const selectedOption = options.find((o) => o.value === currentValue) ?? null
          const missingKey = Boolean(selectedOption && !selectedOption.hasKey)

          return (
            <div
              key={scene}
              className="space-y-1 rounded-md border border-border/60 bg-muted/10 px-3 py-2"
            >
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <span className="text-sm font-medium">{t(labelKey)}</span>
                <Select
                  value={currentValue}
                  onValueChange={(v) => void handleChange(scene, v)}
                  disabled={saving || options.length === 0}
                >
                  <SelectTrigger className="h-8 w-full text-xs sm:w-[280px] [&>span]:flex [&>span]:min-w-0 [&>span]:items-center [&>span]:truncate">
                    <SelectValue
                      placeholder={
                        options.length === 0
                          ? (t('ai.editor.binding.noOptions') as string)
                          : (t('ai.editor.binding.placeholder') as string)
                      }
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {options.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        <span className="inline-flex min-w-0 items-center gap-1.5">
                          <ProviderLogo provider={opt.provider} size="xs" />
                          <span className="truncate">
                            {opt.provider.name} · {opt.model.displayName || opt.model.id}
                            {!opt.hasKey ? ` (${t('ai.editor.binding.noApiKeyShort')})` : ''}
                          </span>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {isBoundUnavailable ? (
                <p className="flex items-center gap-1 text-[11px] text-amber-600 dark:text-amber-400">
                  <AlertTriangle className="h-3 w-3 shrink-0" />
                  {t('ai.editor.binding.unavailableHint')}
                </p>
              ) : missingKey ? (
                <p className="flex items-center gap-1 text-[11px] text-amber-600 dark:text-amber-400">
                  <AlertTriangle className="h-3 w-3 shrink-0" />
                  {t('ai.editor.binding.missingKeyHint')}
                </p>
              ) : null}
            </div>
          )
        })}
      </CardContent>
    </Card>
  )
}
