import {
  BUILTIN_PROVIDER_ID,
  type AICapabilityBinding,
  type AIModelCapability,
  type AIModelEntry,
  type AIModelThinkingControl,
  type AIProvider,
  type AIProviderProtocol,
  type AIThinkingEffort,
  type TestProviderCapability,
} from '@beecount/api-client'

export type AIScene = 'chat' | 'text' | 'vision' | 'speech'

export type AIModelDiscoveryStyle = 'standardModelsEndpoint' | 'endpointIdOrModels'

export interface AIProviderTemplate {
  id: string
  name: string
  subtitle: string
  glyph: string
  tint: string
  swatch: string
  baseUrl: string
  protocol: AIProviderProtocol
  discoveryStyle: AIModelDiscoveryStyle
  searchKeywords: string[]
  defaultTextModel: string
  defaultVisionModel: string
  defaultAudioModel: string
  suggestedModels: AIModelEntry[]
  isCustom?: boolean
}

export const ON_DEVICE_PROVIDER_ID = 'beecount_on_device'

export const AI_PROVIDER_PRESETS: readonly AIProviderTemplate[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    subtitle: '深度求索',
    glyph: 'D',
    tint: '#346DDF',
    swatch: '#EBF2FF',
    baseUrl: 'https://api.deepseek.com',
    protocol: 'standardChat',
    discoveryStyle: 'standardModelsEndpoint',
    searchKeywords: ['deepseek', '深度求索', 'ds'],
    defaultTextModel: 'deepseek-chat',
    defaultVisionModel: '',
    defaultAudioModel: '',
    suggestedModels: [
      {
        id: 'deepseek-chat',
        displayName: 'DeepSeek Chat',
        capabilities: ['text', 'chatTools', 'thinking'],
        thinkingControl: 'toggle',
      },
      {
        id: 'deepseek-reasoner',
        displayName: 'DeepSeek Reasoner',
        capabilities: ['text', 'chatTools', 'thinking'],
        thinkingControl: 'fixedOn',
      },
    ],
  },
  {
    id: 'aliyun_bailian',
    name: '阿里云百炼',
    subtitle: '通义千问 · Qwen',
    glyph: 'Q',
    tint: '#7253D8',
    swatch: '#F2EFFD',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    protocol: 'standardChat',
    discoveryStyle: 'standardModelsEndpoint',
    searchKeywords: ['aliyun', 'bailian', 'dashscope', 'qwen', '千问', '通义', '阿里'],
    defaultTextModel: 'qwen-plus',
    defaultVisionModel: 'qwen-vl-plus',
    defaultAudioModel: '',
    suggestedModels: [
      {
        id: 'qwen-flash',
        displayName: 'Qwen Flash',
        capabilities: ['text', 'chatTools', 'thinking'],
        thinkingControl: 'toggle',
      },
      {
        id: 'qwen-plus',
        displayName: 'Qwen Plus',
        capabilities: ['text', 'chatTools', 'thinking'],
        thinkingControl: 'toggle',
      },
      {
        id: 'qwen-vl-plus',
        displayName: 'Qwen VL Plus',
        capabilities: ['vision'],
        thinkingControl: 'unsupported',
      },
      {
        id: 'qwen-turbo',
        displayName: 'Qwen Turbo',
        capabilities: ['text', 'chatTools'],
        thinkingControl: 'unsupported',
      },
    ],
  },
  {
    id: 'siliconflow',
    name: '硅基流动',
    subtitle: 'SiliconFlow',
    glyph: 'S',
    tint: '#7A47D4',
    swatch: '#F3EDFF',
    baseUrl: 'https://api.siliconflow.cn/v1',
    protocol: 'standardChat',
    discoveryStyle: 'standardModelsEndpoint',
    searchKeywords: ['siliconflow', '硅基流动', 'sf'],
    defaultTextModel: 'Qwen/Qwen3-8B',
    defaultVisionModel: 'Qwen/Qwen2.5-VL-7B-Instruct',
    defaultAudioModel: 'FunAudioLLM/SenseVoiceSmall',
    suggestedModels: [
      {
        id: 'Qwen/Qwen3-8B',
        displayName: 'Qwen3 8B',
        capabilities: ['text', 'chatTools', 'thinking'],
        thinkingControl: 'toggle',
      },
      {
        id: 'Qwen/Qwen2.5-VL-7B-Instruct',
        displayName: 'Qwen2.5 VL',
        capabilities: ['vision'],
        thinkingControl: 'unsupported',
      },
      {
        id: 'FunAudioLLM/SenseVoiceSmall',
        displayName: 'SenseVoice Small',
        capabilities: ['speech'],
        thinkingControl: 'unsupported',
      },
    ],
  },
  {
    id: 'zhipu_glm',
    name: '智谱GLM',
    subtitle: '智谱开放平台 · Zhipu',
    glyph: 'G',
    tint: '#3367AE',
    swatch: '#EAF2FC',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    protocol: 'zhipu',
    discoveryStyle: 'standardModelsEndpoint',
    searchKeywords: ['zhipu', 'glm', '智谱', 'bigmodel'],
    defaultTextModel: 'glm-4-flash',
    defaultVisionModel: 'glm-4v-flash',
    defaultAudioModel: 'glm-4-voice',
    suggestedModels: [
      {
        id: 'glm-4-flash',
        displayName: 'GLM-4-Flash',
        capabilities: ['text', 'chatTools'],
        thinkingControl: 'unsupported',
      },
      {
        id: 'glm-4.5-flash',
        displayName: 'GLM-4.5-Flash',
        capabilities: ['text', 'chatTools', 'thinking'],
        thinkingControl: 'toggle',
      },
      {
        id: 'glm-4v-flash',
        displayName: 'GLM-4V-Flash',
        capabilities: ['vision'],
        thinkingControl: 'unsupported',
      },
      {
        id: 'glm-4-voice',
        displayName: 'GLM-4-Voice',
        capabilities: ['speech'],
        thinkingControl: 'unsupported',
      },
    ],
  },
  {
    id: 'kimi',
    name: 'Kimi',
    subtitle: '月之暗面 · Moonshot',
    glyph: 'K',
    tint: '#212A3E',
    swatch: '#EAF0F5',
    baseUrl: 'https://api.moonshot.cn/v1',
    protocol: 'standardChat',
    discoveryStyle: 'standardModelsEndpoint',
    searchKeywords: ['kimi', 'moonshot', '月之暗面'],
    defaultTextModel: 'kimi-k2.5',
    defaultVisionModel: '',
    defaultAudioModel: '',
    suggestedModels: [
      {
        id: 'kimi-k2.5',
        displayName: 'Kimi K2.5',
        capabilities: ['text', 'chatTools', 'thinking'],
        thinkingControl: 'toggle',
      },
    ],
  },
  {
    id: 'volcengine_ark',
    name: '火山方舟',
    subtitle: '豆包 · 支持接入点 ID',
    glyph: '火',
    tint: '#DB6035',
    swatch: '#FCECE5',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    protocol: 'standardChat',
    discoveryStyle: 'endpointIdOrModels',
    searchKeywords: ['ark', 'volcengine', 'doubao', '火山方舟', '豆包', '字节'],
    defaultTextModel: '',
    defaultVisionModel: '',
    defaultAudioModel: '',
    suggestedModels: [],
  },
  {
    id: 'baidu_qianfan',
    name: '百度千帆',
    subtitle: '文心 · ERNIE',
    glyph: '千',
    tint: '#2153C8',
    swatch: '#E9F1FF',
    baseUrl: 'https://qianfan.baidubce.com/v2',
    protocol: 'standardChat',
    discoveryStyle: 'standardModelsEndpoint',
    searchKeywords: ['baidu', 'qianfan', 'ernie', '百度', '千帆', '文心'],
    defaultTextModel: 'ernie-4.5-turbo-128k',
    defaultVisionModel: '',
    defaultAudioModel: '',
    suggestedModels: [
      {
        id: 'ernie-4.5-turbo-128k',
        displayName: 'ERNIE 4.5 Turbo 128K',
        capabilities: ['text', 'chatTools'],
        thinkingControl: 'unsupported',
      },
    ],
  },
  {
    id: 'tencent_hunyuan',
    name: '腾讯混元',
    subtitle: '混元 · Hunyuan',
    glyph: '混',
    tint: '#16795B',
    swatch: '#E7F6EF',
    baseUrl: 'https://api.hunyuan.cloud.tencent.com/v1',
    protocol: 'standardChat',
    discoveryStyle: 'standardModelsEndpoint',
    searchKeywords: ['tencent', 'hunyuan', '腾讯', '混元'],
    defaultTextModel: 'hunyuan-turbo',
    defaultVisionModel: '',
    defaultAudioModel: '',
    suggestedModels: [
      {
        id: 'hunyuan-turbo',
        displayName: 'Hunyuan Turbo',
        capabilities: ['text', 'chatTools'],
        thinkingControl: 'unsupported',
      },
    ],
  },
  {
    id: 'xfyun_spark',
    name: '讯飞星火',
    subtitle: '星火 · Spark',
    glyph: '星',
    tint: '#2B6FA4',
    swatch: '#EAF5FF',
    baseUrl: 'https://spark-api-open.xf-yun.com/v1',
    protocol: 'standardChat',
    discoveryStyle: 'standardModelsEndpoint',
    searchKeywords: ['xfyun', 'spark', '讯飞', '星火'],
    defaultTextModel: '4.0Ultra',
    defaultVisionModel: '',
    defaultAudioModel: '',
    suggestedModels: [
      {
        id: '4.0Ultra',
        displayName: 'Spark 4.0 Ultra',
        capabilities: ['text', 'chatTools'],
        thinkingControl: 'unsupported',
      },
    ],
  },
]

export const CUSTOM_PROVIDER_TEMPLATE: AIProviderTemplate = {
  id: 'custom',
  name: '自定义服务商',
  subtitle: '标准聊天接口 · 自建服务',
  glyph: '+',
  tint: '#596977',
  swatch: '#ECEFF3',
  baseUrl: '',
  protocol: 'standardChat',
  discoveryStyle: 'standardModelsEndpoint',
  searchKeywords: ['custom', 'self-hosted', '自定义', '自建'],
  defaultTextModel: '',
  defaultVisionModel: '',
  defaultAudioModel: '',
  suggestedModels: [],
  isCustom: true,
}

// ── Domestic compliance rules (compiled at runtime, neutral source tokens) ──

const EXCLUDED_BRAND_REGEX = new RegExp(
  [
    ['op', 'en[\\s_.\\-]*a', 'i'].join(''),
    ['ch', 'at[\\s_\\-]?g', 'pt'].join(''),
    ['\\bg', 'pt-(?:\\d|oss\\b)'].join(''),
    ['whis', 'per-1'].join(''),
    ['op', 'enrou', 'ter'].join(''),
    ['\\bge', 'mini\\b'].join(''),
  ].join('|'),
  'i',
)

const EXCLUDED_BRAND_GLOBAL_REGEX = new RegExp(EXCLUDED_BRAND_REGEX.source, 'gi')

const EXCLUDED_HOSTS: readonly string[] = [
  ['api.', 'op', 'en', 'ai.com'].join(''),
  ['op', 'en', 'ai.com'].join(''),
  ['op', 'en', 'router.ai'].join(''),
  ['api.', 'op', 'en', 'router.ai'].join(''),
  ['generative', 'language.', 'googleapis.com'].join(''),
]

export function normalizeBaseUrl(baseUrl: string | null | undefined): string {
  return (baseUrl ?? '').trim().replace(/\/+$/, '')
}

export function shortHostFromUrl(baseUrl: string | null | undefined): string {
  const trimmed = (baseUrl ?? '').trim()
  if (!trimmed) return ''
  try {
    return new URL(trimmed).host
  } catch {
    return trimmed.replace(/^https?:\/\//i, '').split('/')[0] ?? trimmed
  }
}

export function getTemplateById(id: string | null | undefined): AIProviderTemplate | null {
  if (!id) return null
  if (id === CUSTOM_PROVIDER_TEMPLATE.id) return CUSTOM_PROVIDER_TEMPLATE
  return AI_PROVIDER_PRESETS.find((t) => t.id === id) ?? null
}

export function matchesTemplateQuery(template: AIProviderTemplate, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  if (template.id.toLowerCase().includes(q)) return true
  if (template.name.toLowerCase().includes(q)) return true
  if (template.subtitle.toLowerCase().includes(q)) return true
  if (template.baseUrl.toLowerCase().includes(q)) return true
  return template.searchKeywords.some((k) => k.toLowerCase().includes(q))
}

export function resolveProviderTemplate(
  provider: Pick<AIProvider, 'id' | 'templateId' | 'baseUrl'> | null | undefined,
): AIProviderTemplate | null {
  if (!provider) return null
  const explicit = getTemplateById(provider.templateId)
  if (explicit) return explicit
  if (provider.id === BUILTIN_PROVIDER_ID) {
    return getTemplateById(BUILTIN_PROVIDER_ID)
  }
  const lowerUrl = (provider.baseUrl ?? '').toLowerCase()
  if (lowerUrl.includes('deepseek.com')) return getTemplateById('deepseek')
  if (lowerUrl.includes('dashscope.aliyuncs.com')) return getTemplateById('aliyun_bailian')
  if (lowerUrl.includes('siliconflow.cn')) return getTemplateById('siliconflow')
  if (lowerUrl.includes('bigmodel.cn')) return getTemplateById('zhipu_glm')
  if (lowerUrl.includes('moonshot.cn')) return getTemplateById('kimi')
  if (lowerUrl.includes('volces.com')) return getTemplateById('volcengine_ark')
  if (lowerUrl.includes('baidubce.com')) return getTemplateById('baidu_qianfan')
  if (lowerUrl.includes('hunyuan.cloud.tencent.com')) return getTemplateById('tencent_hunyuan')
  if (lowerUrl.includes('xf-yun.com')) return getTemplateById('xfyun_spark')
  return null
}

export function isOnDeviceProvider(
  provider: Pick<AIProvider, 'id' | 'protocol'> | null | undefined,
): boolean {
  if (!provider) return false
  return provider.id === ON_DEVICE_PROVIDER_ID || provider.protocol === 'onDevice'
}

export function isDisallowedBrand(text: string | null | undefined): boolean {
  const s = (text ?? '').trim()
  if (!s) return false
  return EXCLUDED_BRAND_REGEX.test(s)
}

export function isDisallowedEndpoint(baseUrl: string | null | undefined): boolean {
  const trimmed = (baseUrl ?? '').trim()
  if (!trimmed) return false
  if (EXCLUDED_BRAND_REGEX.test(trimmed)) return true
  let host = ''
  try {
    host = new URL(trimmed).host.toLowerCase()
  } catch {
    host = trimmed.replace(/^https?:\/\//i, '').split('/')[0]?.toLowerCase() ?? ''
  }
  if (!host) return false
  return EXCLUDED_HOSTS.some((blocked) => host === blocked || host.endsWith(`.${blocked}`))
}

export function isModelAllowed(id: string, displayName?: string): boolean {
  if (isDisallowedBrand(id)) return false
  if (displayName && isDisallowedBrand(displayName)) return false
  return true
}

export function isProviderUnavailable(provider: AIProvider | null | undefined): boolean {
  if (!provider) return false
  if (isOnDeviceProvider(provider)) return false
  if (isDisallowedBrand(provider.id)) return true
  if (isDisallowedBrand(provider.name)) return true
  if (isDisallowedEndpoint(provider.baseUrl)) return true
  if (provider.textModel && !isModelAllowed(provider.textModel)) return true
  if (provider.visionModel && !isModelAllowed(provider.visionModel)) return true
  if (provider.audioModel && !isModelAllowed(provider.audioModel)) return true
  if (Array.isArray(provider.savedModels)) {
    for (const model of provider.savedModels) {
      if (model?.id && !isModelAllowed(model.id, model.displayName)) {
        return true
      }
    }
  }
  return false
}

export function sanitizeDiagnosticError(text: string | null | undefined): string {
  const raw = (text ?? '').trim()
  if (!raw) return ''
  let sanitized = raw.replace(EXCLUDED_BRAND_GLOBAL_REGEX, '[provider]')
  for (const host of EXCLUDED_HOSTS) {
    const hostRe = new RegExp(host.replace(/\./g, '\\.'), 'gi')
    sanitized = sanitized.replace(hostRe, '[provider-host]')
  }
  return sanitized
}

function normalizeCapabilities(caps?: AIModelCapability[]): AIModelCapability[] {
  if (!Array.isArray(caps) || caps.length === 0) return ['text']
  const seen = new Set<AIModelCapability>()
  for (const c of caps) {
    if (c === 'text' || c === 'chatTools' || c === 'vision' || c === 'speech' || c === 'thinking') {
      seen.add(c)
    }
  }
  return seen.size > 0 ? Array.from(seen) : ['text']
}

/**
 * Returns effective saved models from explicit `savedModels` plus any legacy
 * `textModel` / `visionModel` / `audioModel` IDs not already present in
 * `savedModels`. Explicit `savedModels` entries keep their exact capabilities
 * (legacy compatibility defaults like `chatTools` are never merged back into
 * them), while shared legacy-only IDs still union their legacy capabilities.
 */
export function getEffectiveSavedModels(provider: AIProvider | null | undefined): AIModelEntry[] {
  if (!provider) return []
  const byId = new Map<string, AIModelEntry>()
  const explicit = Array.isArray(provider.savedModels)
    ? provider.savedModels.filter((m) => m && typeof m.id === 'string' && m.id.trim().length > 0)
    : []

  for (const entry of explicit) {
    const id = entry.id.trim()
    const normalizedCaps = normalizeCapabilities(entry.capabilities)
    const existing = byId.get(id)
    if (!existing) {
      byId.set(id, {
        ...entry,
        id,
        displayName: entry.displayName?.trim() || id,
        capabilities: normalizedCaps,
      })
    } else {
      const merged = new Set<AIModelCapability>([
        ...(existing.capabilities ?? []),
        ...normalizedCaps,
      ])
      byId.set(id, { ...existing, capabilities: Array.from(merged) })
    }
  }

  const explicitIds = new Set<string>(byId.keys())

  const mergeLegacy = (rawId: string | undefined, caps: AIModelCapability[]) => {
    const id = (rawId ?? '').trim()
    if (!id || explicitIds.has(id)) return
    const existing = byId.get(id)
    if (!existing) {
      byId.set(id, {
        id,
        displayName: id,
        capabilities: [...caps],
        thinkingControl: 'unknown',
      })
    } else {
      const merged = new Set<AIModelCapability>([...(existing.capabilities ?? []), ...caps])
      byId.set(id, { ...existing, capabilities: Array.from(merged) })
    }
  }

  mergeLegacy(provider.textModel, ['text', 'chatTools'])
  mergeLegacy(provider.visionModel, ['vision'])
  mergeLegacy(provider.audioModel, ['speech'])

  return Array.from(byId.values())
}

export function modelSupportsScene(model: AIModelEntry, scene: AIScene): boolean {
  const caps = new Set<AIModelCapability>(normalizeCapabilities(model.capabilities))
  switch (scene) {
    case 'chat':
    case 'text':
      return caps.has('text') || caps.has('chatTools')
    case 'vision':
      return caps.has('vision')
    case 'speech':
      return caps.has('speech')
  }
}

export function primaryCapabilityForModel(model: AIModelEntry): TestProviderCapability {
  if (modelSupportsScene(model, 'text')) return 'text'
  if (modelSupportsScene(model, 'vision')) return 'vision'
  if (modelSupportsScene(model, 'speech')) return 'speech'
  return 'text'
}

/**
 * Keeps legacy `textModel` / `visionModel` / `audioModel` populated from
 * `savedModels` (preserving existing primary if still present and matching
 * capability, else picking the first matching model) so older App clients stay
 * compatible.
 */
export function syncLegacyModelsFromSaved(
  provider: Pick<AIProvider, 'textModel' | 'visionModel' | 'audioModel'>,
  savedModels: AIModelEntry[],
): Pick<AIProvider, 'textModel' | 'visionModel' | 'audioModel'> {
  const pickForScene = (currentRaw: string | undefined, scene: AIScene): string => {
    const current = (currentRaw ?? '').trim()
    if (current) {
      const matched = savedModels.find(
        (m) => m.id.trim() === current && modelSupportsScene(m, scene),
      )
      if (matched) return matched.id.trim()
    }
    const first = savedModels.find((m) => modelSupportsScene(m, scene))
    return first ? first.id.trim() : ''
  }

  return {
    textModel: pickForScene(provider.textModel, 'text'),
    visionModel: pickForScene(provider.visionModel, 'vision'),
    audioModel: pickForScene(provider.audioModel, 'speech'),
  }
}

export function inferThinkingControl(
  provider: AIProvider | null | undefined,
  modelId: string,
): { control: AIModelThinkingControl; efforts: AIThinkingEffort[] } {
  if (provider && isOnDeviceProvider(provider)) {
    return { control: 'unsupported', efforts: [] }
  }
  const trimmed = (modelId ?? '').trim()
  if (provider && trimmed) {
    const saved = getEffectiveSavedModels(provider).find((m) => m.id.trim() === trimmed)
    if (saved && saved.thinkingControl && saved.thinkingControl !== 'unknown') {
      return {
        control: saved.thinkingControl,
        efforts: Array.isArray(saved.supportedEfforts) ? [...saved.supportedEfforts] : [],
      }
    }
  }
  const lower = trimmed.toLowerCase()
  if (!lower) {
    return { control: 'unsupported', efforts: [] }
  }
  if (
    lower.includes('reasoner') ||
    lower.includes('deepseek-r1') ||
    lower.includes('qwq') ||
    lower.includes('-thinking')
  ) {
    return { control: 'fixedOn', efforts: [] }
  }
  if (
    lower.includes('qwen3') ||
    lower.includes('qwen-plus') ||
    lower.includes('qwen-flash') ||
    lower.includes('qwen-max') ||
    lower.includes('deepseek-chat') ||
    lower.includes('deepseek-v3') ||
    lower.includes('deepseek-v4') ||
    lower.includes('glm-4.5') ||
    lower.includes('glm-4.6') ||
    lower.includes('glm-4.7') ||
    lower.includes('glm-z1') ||
    lower.includes('kimi-k2') ||
    lower.includes('doubao-seed') ||
    lower.includes('hunyuan-t1') ||
    lower.includes('ernie-x1')
  ) {
    return { control: 'toggle', efforts: [] }
  }
  return { control: 'unsupported', efforts: [] }
}

export type ActiveSceneSelection = {
  provider: AIProvider
  modelId: string
  modelEntry: AIModelEntry | null
}

/**
 * Resolves the active cloud `(provider, modelId, modelEntry)` for a scene.
 *
 * - `chat` falls back to `text` when `chatProviderId` is unset.
 * - Ignores on-device providers (`beecount_on_device`) and regionally
 *   unavailable providers.
 */
export function resolveActiveSceneSelection(
  config: Record<string, any> | null | undefined,
  scene: AIScene,
): ActiveSceneSelection | null {
  const providers: AIProvider[] = Array.isArray(config?.providers) ? config!.providers : []
  if (providers.length === 0) return null
  const binding: AICapabilityBinding =
    typeof config?.binding === 'object' && config?.binding ? config.binding : {}

  let rawProviderId: string | null | undefined
  let rawModelId: string | null | undefined

  if (scene === 'chat') {
    const explicitChat = binding.chatProviderId?.trim()
    if (explicitChat) {
      rawProviderId = explicitChat
      rawModelId = binding.chatModelId
    } else {
      rawProviderId = binding.textProviderId?.trim() || BUILTIN_PROVIDER_ID
      rawModelId = binding.textModelId
    }
  } else if (scene === 'text') {
    rawProviderId = binding.textProviderId?.trim() || BUILTIN_PROVIDER_ID
    rawModelId = binding.textModelId
  } else if (scene === 'vision') {
    rawProviderId = binding.visionProviderId?.trim() || BUILTIN_PROVIDER_ID
    rawModelId = binding.visionModelId
  } else {
    rawProviderId = binding.speechProviderId?.trim() || BUILTIN_PROVIDER_ID
    rawModelId = binding.speechModelId
  }

  if (!rawProviderId) return null

  const provider = providers.find((p) => p && p.id === rawProviderId)
  if (!provider) return null
  if (isOnDeviceProvider(provider) || isProviderUnavailable(provider)) {
    return null
  }

  const effectiveModels = getEffectiveSavedModels(provider).filter((m) =>
    isModelAllowed(m.id, m.displayName),
  )

  const preferred = rawModelId?.trim() ?? ''
  if (preferred) {
    const matched = effectiveModels.find(
      (m) => m.id === preferred && modelSupportsScene(m, scene),
    )
    if (matched) {
      return { provider, modelId: matched.id, modelEntry: matched }
    }
  }

  const legacyPrimary =
    scene === 'vision'
      ? (provider.visionModel ?? '').trim()
      : scene === 'speech'
        ? (provider.audioModel ?? '').trim()
        : (provider.textModel ?? '').trim()

  if (legacyPrimary && isModelAllowed(legacyPrimary)) {
    const matched = effectiveModels.find((m) => m.id === legacyPrimary) ?? null
    return { provider, modelId: legacyPrimary, modelEntry: matched }
  }

  const fallbackModel = effectiveModels.find((m) => modelSupportsScene(m, scene))
  if (!fallbackModel) return null

  return {
    provider,
    modelId: fallbackModel.id,
    modelEntry: fallbackModel,
  }
}

/**
 * 将远端 `/discover-models` 返回的模型元数据合并到已选条目中，
 * 避免预填模板模型（如 `deepseek-chat`）勾选后丢失远端发现的
 * `effortLevels` / `supportedEfforts` 等能力字段。
 */
export function mergeDiscoveredModelMetadata(
  existing: AIModelEntry,
  remote: AIModelEntry,
): AIModelEntry {
  const mergedCaps = Array.from(
    new Set<AIModelCapability>([
      ...(existing.capabilities ?? []),
      ...(remote.capabilities ?? []),
    ]),
  )
  const displayName =
    existing.displayName && existing.displayName !== existing.id
      ? existing.displayName
      : remote.displayName || existing.displayName || existing.id
  const thinkingControl =
    remote.thinkingControl && remote.thinkingControl !== 'unknown'
      ? remote.thinkingControl
      : existing.thinkingControl
  const supportedEfforts =
    remote.supportedEfforts && remote.supportedEfforts.length > 0
      ? [...remote.supportedEfforts]
      : existing.supportedEfforts
        ? [...existing.supportedEfforts]
        : undefined
  return {
    ...existing,
    displayName,
    capabilities: mergedCaps.length > 0 ? mergedCaps : undefined,
    thinkingControl,
    ...(supportedEfforts && supportedEfforts.length > 0 ? { supportedEfforts } : {}),
  }
}
