/**
 * AI 配置 merge / delete-fallback helper —— 跟 mobile `AIProviderManager`
 * 行为对齐。
 *
 * server 的 PATCH /profile/me 对 ai_config 是**整体替换**语义:web 任何
 * 修改都得先读当前 ai_config + 改动 + 整体推,否则 mobile-only 字段
 * (custom_prompt / strategy / bill_extraction_enabled / use_vision)会被
 * 默认值覆盖。
 *
 * 设计:.docs/web-ai-config-edit.md §3.3 / §3.4
 */
import type { AICapabilityBinding, AIConfig, AIProvider } from '@beecount/api-client'
import { BUILTIN_PROVIDER_ID } from '@beecount/api-client'

import {
  type AIScene,
  getEffectiveSavedModels,
  isModelAllowed,
  isOnDeviceProvider,
  modelSupportsScene,
} from './aiProviderTemplates'

/**
 * Merge 当前 ai_config 和增量 patch,返回整体替换用的 snapshot。
 *
 * 关键点:
 *  - `...(current ?? {})` spread 让所有现有字段(含未来 mobile 加的)透传保留
 *  - 只对 web 管的字段(providers / binding)给默认值兜底
 *  - **不**给 mobile-only 字段(custom_prompt / strategy / bill_extraction_enabled
 *    / use_vision)或 `thinking` 写默认值 —— 否则 current 没有这字段时,我们写空值
 *    会通过 PATCH 推到 server,server 广播给 mobile,**mobile applyFromServer
 *    会把本地真实值覆盖成空**。
 *
 *    判断规则:仅在 patch 显式传入时才写;否则交给 ...current spread 透传(有
 *    就保留,没有就保持没有)。
 */
export function mergeAiConfig(
  current: Record<string, any> | null | undefined,
  patch: Partial<AIConfig>
): AIConfig {
  const safeCurrent = (current ?? {}) as Record<string, any>
  const result: Record<string, any> = {
    ...safeCurrent,
    providers: patch.providers ?? safeCurrent.providers ?? [],
    binding: patch.binding ?? safeCurrent.binding ?? {},
  }
  if (patch.thinking !== undefined) {
    const currentThinking =
      safeCurrent.thinking && typeof safeCurrent.thinking === 'object'
        ? safeCurrent.thinking
        : {}
    result.thinking = {
      ...currentThinking,
      ...patch.thinking,
    }
  }
  // mobile-only 字段:仅在 patch 明确指定时覆盖;否则 ...safeCurrent spread 已透传
  if (patch.custom_prompt !== undefined) result.custom_prompt = patch.custom_prompt
  if (patch.strategy !== undefined) result.strategy = patch.strategy
  if (patch.bill_extraction_enabled !== undefined) {
    result.bill_extraction_enabled = patch.bill_extraction_enabled
  }
  if (patch.use_vision !== undefined) result.use_vision = patch.use_vision
  return result as AIConfig
}

/**
 * 删除一个 provider + 自动调整 binding(被解绑的场景 fallback 到 zhipu_glm,
 * 并清理对应 `*ModelId`,避免残留被删服务商的旧模型 ID)。
 *
 * 返回 `null` = 拒绝删除(目标是内置 / 不存在)。这是跟 mobile
 * `AIProviderManager.deleteProvider` 第 170-173 行的硬约束对齐 —— UI 层
 * 不应该暴露删除内置的路径,helper 这里再做一次防御性检查。
 */
export function applyDeleteFallback(
  providers: AIProvider[],
  binding: AICapabilityBinding,
  deletedId: string
): { providers: AIProvider[]; binding: AICapabilityBinding } | null {
  const target = providers.find((p) => p.id === deletedId)
  if (!target) return null
  if (target.isBuiltIn) return null

  const nextProviders = providers.filter((p) => p.id !== deletedId)
  const hasBuiltIn = nextProviders.some((p) => p.id === BUILTIN_PROVIDER_ID)
  const next: AICapabilityBinding = { ...binding }

  const fallbackScene = (
    providerKey: 'chatProviderId' | 'textProviderId' | 'visionProviderId' | 'speechProviderId',
    modelKey: 'chatModelId' | 'textModelId' | 'visionModelId' | 'speechModelId',
  ) => {
    if (next[providerKey] === deletedId) {
      if (hasBuiltIn) {
        next[providerKey] = BUILTIN_PROVIDER_ID
      } else {
        delete next[providerKey]
      }
      delete next[modelKey]
    }
  }

  fallbackScene('chatProviderId', 'chatModelId')
  fallbackScene('textProviderId', 'textModelId')
  fallbackScene('visionProviderId', 'visionModelId')
  fallbackScene('speechProviderId', 'speechModelId')

  return { providers: nextProviders, binding: next }
}

const SCENE_BINDING_KEYS: ReadonlyArray<{
  scene: AIScene
  providerKey: 'chatProviderId' | 'textProviderId' | 'visionProviderId' | 'speechProviderId'
  modelKey: 'chatModelId' | 'textModelId' | 'visionModelId' | 'speechModelId'
}> = [
  { scene: 'chat', providerKey: 'chatProviderId', modelKey: 'chatModelId' },
  { scene: 'text', providerKey: 'textProviderId', modelKey: 'textModelId' },
  { scene: 'vision', providerKey: 'visionProviderId', modelKey: 'visionModelId' },
  { scene: 'speech', providerKey: 'speechProviderId', modelKey: 'speechModelId' },
]

/**
 * 清理已从对应服务商中删除或不再支持该场景的失效 `*ModelId`，避免保存服务商后
 * `ai_config.binding` 残留无效模型 ID 导致 Web 与后端解析状态分裂。
 *
 * 传入 `targetProviderId` 时仅校验绑定到该服务商的场景，不影响其他服务商（含端侧）。
 */
export function pruneStaleSceneBindings(
  providers: AIProvider[],
  binding: AICapabilityBinding | null | undefined,
  targetProviderId?: string,
  domesticOnly = false,
): AICapabilityBinding {
  const next: AICapabilityBinding = { ...(binding ?? {}) }
  for (const { scene, providerKey, modelKey } of SCENE_BINDING_KEYS) {
    const modelId = next[modelKey]?.trim()
    if (!modelId) continue
    const providerId =
      next[providerKey]?.trim() || (scene !== 'chat' ? BUILTIN_PROVIDER_ID : '')
    if (!providerId) continue
    if (targetProviderId && providerId !== targetProviderId) continue
    const provider = providers.find((p) => p.id === providerId)
    if (!provider || isOnDeviceProvider(provider)) continue
    const stillValid = getEffectiveSavedModels(provider).some(
      (m) =>
        m.id === modelId &&
        isModelAllowed(m.id, m.displayName, domesticOnly) &&
        modelSupportsScene(m, scene),
    )
    if (!stillValid) {
      delete next[modelKey]
    }
  }
  return next
}

/** 当前 binding 里被指定 providerId 占用的场景名,用于 delete confirm 时显示。 */
export function capabilitiesBoundTo(
  binding: AICapabilityBinding | null | undefined,
  providerId: string
): Array<'chat' | 'text' | 'vision' | 'speech'> {
  const result: Array<'chat' | 'text' | 'vision' | 'speech'> = []
  if (!binding) return result
  if (binding.chatProviderId === providerId) result.push('chat')
  if (binding.textProviderId === providerId) result.push('text')
  if (binding.visionProviderId === providerId) result.push('vision')
  if (binding.speechProviderId === providerId) result.push('speech')
  return result
}
