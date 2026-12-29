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

export type AIProviderRegion = 'domestic' | 'international'

export type AIModelDiscoveryStyle = 'standardModelsEndpoint' | 'endpointIdOrModels'

export interface AIProviderTemplate {
  id: string
  name: string
  subtitle: string
  region: AIProviderRegion
  glyph: string
  tint: string
  swatch: string
  logoPath?: string
  logoMonochrome?: boolean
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

export const DOMESTIC_PROVIDER_TEMPLATES: readonly AIProviderTemplate[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    subtitle: '深度求索',
    region: 'domestic',
    glyph: 'D',
    tint: '#4D6BFE',
    swatch: '#EBF2FF',
    logoPath: '/icons/ai/deepseek.svg',
    logoMonochrome: false,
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
    region: 'domestic',
    glyph: 'Q',
    tint: '#082DFF',
    swatch: '#EEF2FF',
    logoPath: '/icons/ai/aliyun_bailian.svg',
    logoMonochrome: false,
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
    region: 'domestic',
    glyph: 'S',
    tint: '#6E29F6',
    swatch: '#F3EDFF',
    logoPath: '/icons/ai/siliconflow.svg',
    logoMonochrome: false,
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
    region: 'domestic',
    glyph: 'G',
    tint: '#3859FF',
    swatch: '#EAF2FC',
    logoPath: '/icons/ai/zhipu_glm.svg',
    logoMonochrome: false,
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
    region: 'domestic',
    glyph: 'K',
    tint: '#212A3E',
    swatch: '#EAF0F5',
    logoPath: '/icons/ai/kimi.svg',
    logoMonochrome: false,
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
    region: 'domestic',
    glyph: '火',
    tint: '#006EFF',
    swatch: '#E8F4FF',
    logoPath: '/icons/ai/volcengine_ark.svg',
    logoMonochrome: false,
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    protocol: 'standardChat',
    discoveryStyle: 'endpointIdOrModels',
    searchKeywords: ['ark', 'volcengine', 'doubao', '火山方舟', '豆包', '字节'],
    defaultTextModel: '',
    defaultVisionModel: '',
    defaultAudioModel: '',
    suggestedModels: [],
  },
]

export const INTERNATIONAL_PROVIDER_TEMPLATES: readonly AIProviderTemplate[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    subtitle: 'GPT · o3 / o4-mini',
    region: 'international',
    glyph: 'O',
    tint: '#111827',
    swatch: '#F3F4F6',
    logoPath: '/icons/ai/openai.svg',
    logoMonochrome: true,
    baseUrl: 'https://api.openai.com/v1',
    protocol: 'standardChat',
    discoveryStyle: 'standardModelsEndpoint',
    searchKeywords: ['openai', 'gpt', 'chatgpt', 'o1', 'o3', 'o4-mini', 'whisper'],
    defaultTextModel: 'gpt-4o-mini',
    defaultVisionModel: 'gpt-4o-mini',
    defaultAudioModel: 'whisper-1',
    suggestedModels: [
      {
        id: 'gpt-4o-mini',
        displayName: 'GPT-4o mini',
        capabilities: ['text', 'chatTools', 'vision'],
        thinkingControl: 'unsupported',
      },
      {
        id: 'gpt-4o',
        displayName: 'GPT-4o',
        capabilities: ['text', 'chatTools', 'vision'],
        thinkingControl: 'unsupported',
      },
      {
        id: 'o4-mini',
        displayName: 'o4-mini',
        capabilities: ['text', 'chatTools', 'vision', 'thinking'],
        thinkingControl: 'effortLevels',
        supportedEfforts: ['low', 'high'],
      },
      {
        id: 'whisper-1',
        displayName: 'Whisper',
        capabilities: ['speech'],
        thinkingControl: 'unsupported',
      },
    ],
  },
  {
    id: 'gemini',
    name: 'Gemini',
    subtitle: 'Google AI',
    region: 'international',
    glyph: 'G',
    tint: '#3186FF',
    swatch: '#EFF6FF',
    logoPath: '/icons/ai/gemini.svg',
    logoMonochrome: false,
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    protocol: 'standardChat',
    discoveryStyle: 'standardModelsEndpoint',
    searchKeywords: ['gemini', 'google', 'aistudio'],
    defaultTextModel: 'gemini-2.5-flash',
    defaultVisionModel: 'gemini-2.5-flash',
    defaultAudioModel: '',
    suggestedModels: [
      {
        id: 'gemini-2.5-flash',
        displayName: 'Gemini 2.5 Flash',
        capabilities: ['text', 'chatTools', 'vision', 'thinking'],
        thinkingControl: 'toggle',
      },
      {
        id: 'gemini-2.5-pro',
        displayName: 'Gemini 2.5 Pro',
        capabilities: ['text', 'chatTools', 'vision', 'thinking'],
        thinkingControl: 'toggle',
      },
    ],
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    subtitle: '聚合路由 · 多模型',
    region: 'international',
    glyph: 'R',
    tint: '#111827',
    swatch: '#F3F4F6',
    logoPath: '/icons/ai/openrouter.svg',
    logoMonochrome: true,
    baseUrl: 'https://openrouter.ai/api/v1',
    protocol: 'standardChat',
    discoveryStyle: 'standardModelsEndpoint',
    searchKeywords: ['openrouter', 'router', 'aggregator', '聚合', '路由'],
    defaultTextModel: 'openai/gpt-4o-mini',
    defaultVisionModel: '',
    defaultAudioModel: '',
    suggestedModels: [
      {
        id: 'openai/gpt-4o-mini',
        displayName: 'GPT-4o mini (OpenRouter)',
        capabilities: ['text', 'chatTools', 'vision'],
        thinkingControl: 'unsupported',
      },
      {
        id: 'anthropic/claude-sonnet-4.5',
        displayName: 'Claude Sonnet 4.5 (OpenRouter)',
        capabilities: ['text', 'chatTools', 'vision', 'thinking'],
        thinkingControl: 'toggle',
      },
      {
        id: 'google/gemini-2.5-flash',
        displayName: 'Gemini 2.5 Flash (OpenRouter)',
        capabilities: ['text', 'chatTools', 'vision', 'thinking'],
        thinkingControl: 'toggle',
      },
    ],
  },
  {
    id: 'xai',
    name: 'xAI',
    subtitle: 'Grok',
    region: 'international',
    glyph: 'X',
    tint: '#111827',
    swatch: '#F3F4F6',
    logoPath: '/icons/ai/xai.svg',
    logoMonochrome: true,
    baseUrl: 'https://api.x.ai/v1',
    protocol: 'standardChat',
    discoveryStyle: 'standardModelsEndpoint',
    searchKeywords: ['xai', 'grok', 'x.ai'],
    defaultTextModel: 'grok-3-mini',
    defaultVisionModel: 'grok-2-vision-1212',
    defaultAudioModel: '',
    suggestedModels: [
      {
        id: 'grok-3-mini',
        displayName: 'Grok 3 Mini',
        capabilities: ['text', 'chatTools', 'thinking'],
        thinkingControl: 'effortLevels',
        supportedEfforts: ['low', 'high'],
      },
      {
        id: 'grok-3',
        displayName: 'Grok 3',
        capabilities: ['text', 'chatTools'],
        thinkingControl: 'unsupported',
      },
      {
        id: 'grok-2-vision-1212',
        displayName: 'Grok 2 Vision',
        capabilities: ['vision'],
        thinkingControl: 'unsupported',
      },
    ],
  },
  {
    id: 'groq',
    name: 'Groq',
    subtitle: '高速推理 · Llama / Whisper',
    region: 'international',
    glyph: 'Q',
    tint: '#111827',
    swatch: '#F3F4F6',
    logoPath: '/icons/ai/groq.svg',
    logoMonochrome: true,
    baseUrl: 'https://api.groq.com/openai/v1',
    protocol: 'standardChat',
    discoveryStyle: 'standardModelsEndpoint',
    searchKeywords: ['groq', 'llama', 'whisper', 'fast'],
    defaultTextModel: 'llama-3.3-70b-versatile',
    defaultVisionModel: '',
    defaultAudioModel: 'whisper-large-v3-turbo',
    suggestedModels: [
      {
        id: 'llama-3.3-70b-versatile',
        displayName: 'Llama 3.3 70B',
        capabilities: ['text', 'chatTools'],
        thinkingControl: 'unsupported',
      },
      {
        id: 'whisper-large-v3-turbo',
        displayName: 'Whisper Large v3 Turbo',
        capabilities: ['speech'],
        thinkingControl: 'unsupported',
      },
    ],
  },
]

export const ALL_PRESET_TEMPLATES: readonly AIProviderTemplate[] = [
  ...DOMESTIC_PROVIDER_TEMPLATES,
  ...INTERNATIONAL_PROVIDER_TEMPLATES,
]

export const AI_PROVIDER_PRESETS: readonly AIProviderTemplate[] = ALL_PRESET_TEMPLATES

export const CUSTOM_PROVIDER_TEMPLATE: AIProviderTemplate = {
  id: 'custom',
  name: '自定义服务商',
  subtitle: '标准聊天接口 · 自建服务',
  region: 'domestic',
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

export function getVisibleProviderTemplates(
  domesticOnly: boolean,
): readonly AIProviderTemplate[] {
  return domesticOnly ? DOMESTIC_PROVIDER_TEMPLATES : ALL_PRESET_TEMPLATES
}

// ── Optional domestic compliance rules (active only when aiDomesticOnly === true) ──

const EXCLUDED_BRAND_REGEX =
  /open[\s_.\-]*ai|chat[\s_\-]?gpt|\bgpt-(?:\d|oss\b)|whisper-1|anthropic|claude|\bgemini\b|openrouter|\bgrok(?:[-_.\s/\d]|\b)|(?<![a-z0-9])x[\s_.\-]*ai(?![a-z0-9])|groq/i

const EXCLUDED_BRAND_GLOBAL_REGEX = new RegExp(EXCLUDED_BRAND_REGEX.source, 'gi')

const EXCLUDED_HOSTS: readonly string[] = [
  'api.openai.com',
  'openai.com',
  'api.anthropic.com',
  'anthropic.com',
  'generativelanguage.googleapis.com',
  'openrouter.ai',
  'api.openrouter.ai',
  'api.x.ai',
  'x.ai',
  'api.groq.com',
  'groq.com',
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
  return ALL_PRESET_TEMPLATES.find((t) => t.id === id) ?? null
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
  const byId = ALL_PRESET_TEMPLATES.find((t) => t.id === provider.id)
  if (byId) return byId

  const lowerUrl = (provider.baseUrl ?? '').toLowerCase()
  if (lowerUrl.includes('deepseek.com')) return getTemplateById('deepseek')
  if (lowerUrl.includes('dashscope.aliyuncs.com')) return getTemplateById('aliyun_bailian')
  if (lowerUrl.includes('siliconflow.cn')) return getTemplateById('siliconflow')
  if (lowerUrl.includes('bigmodel.cn')) return getTemplateById('zhipu_glm')
  if (lowerUrl.includes('moonshot.cn')) return getTemplateById('kimi')
  if (lowerUrl.includes('volces.com')) return getTemplateById('volcengine_ark')
  if (lowerUrl.includes('generativelanguage.googleapis.com')) return getTemplateById('gemini')
  if (lowerUrl.includes('openai.com')) return getTemplateById('openai')
  if (lowerUrl.includes('openrouter.ai')) return getTemplateById('openrouter')
  if (
    lowerUrl.includes('api.x.ai') ||
    lowerUrl.includes('://x.ai') ||
    lowerUrl.includes('.x.ai')
  ) {
    return getTemplateById('xai')
  }
  if (lowerUrl.includes('groq.com')) return getTemplateById('groq')
  return null
}

export function isOnDeviceProvider(
  provider: Pick<AIProvider, 'id' | 'protocol'> | null | undefined,
): boolean {
  if (!provider) return false
  return provider.id === ON_DEVICE_PROVIDER_ID || provider.protocol === 'onDevice'
}

export function isDisallowedBrand(
  text: string | null | undefined,
  domesticOnly = true,
): boolean {
  if (!domesticOnly) return false
  const s = (text ?? '').trim()
  if (!s) return false
  return EXCLUDED_BRAND_REGEX.test(s)
}

export function isDisallowedEndpoint(
  baseUrl: string | null | undefined,
  domesticOnly = false,
): boolean {
  if (!domesticOnly) return false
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

export function isModelAllowed(
  id: string,
  displayName?: string,
  domesticOnly = false,
): boolean {
  if (!domesticOnly) return true
  if (isDisallowedBrand(id, true)) return false
  if (displayName && isDisallowedBrand(displayName, true)) return false
  return true
}

export function isProviderUnavailable(
  provider: AIProvider | null | undefined,
  domesticOnly = false,
): boolean {
  if (!provider || !domesticOnly) return false
  if (isOnDeviceProvider(provider)) return false
  if (isDisallowedBrand(provider.id, true)) return true
  if (isDisallowedBrand(provider.name, true)) return true
  if (isDisallowedBrand(provider.templateId, true)) return true
  if (isDisallowedEndpoint(provider.baseUrl, true)) return true
  if (provider.textModel && !isModelAllowed(provider.textModel, undefined, true)) return true
  if (provider.visionModel && !isModelAllowed(provider.visionModel, undefined, true)) return true
  if (provider.audioModel && !isModelAllowed(provider.audioModel, undefined, true)) return true
  if (Array.isArray(provider.savedModels)) {
    for (const model of provider.savedModels) {
      if (model?.id && !isModelAllowed(model.id, model.displayName, true)) {
        return true
      }
    }
  }
  return false
}

export function sanitizeDiagnosticError(
  text: string | null | undefined,
  domesticOnly = false,
): string {
  const raw = (text ?? '').trim()
  if (!raw) return ''
  if (!domesticOnly) return raw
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

const EFFORT_LEVELS_MODEL_RE = /(?:^|[/:\-_])(o1|o3|o4-mini)(?:$|[/:\-_])/i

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
    EFFORT_LEVELS_MODEL_RE.test(lower) ||
    lower.includes('gpt-5') ||
    lower.includes('grok-3-mini')
  ) {
    return { control: 'effortLevels', efforts: ['low', 'high'] }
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
    lower.includes('ernie-x1') ||
    lower.includes('gemini-2.5') ||
    lower.includes('claude-3-7') ||
    lower.includes('claude-3.7') ||
    lower.includes('claude-sonnet-4') ||
    lower.includes('claude-opus-4')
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
 * - Ignores on-device providers (`beecount_on_device`) and, when `domesticOnly`
 *   is enabled, regionally unavailable providers.
 */
export function resolveActiveSceneSelection(
  config: Record<string, any> | null | undefined,
  scene: AIScene,
  domesticOnly = false,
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
  if (isOnDeviceProvider(provider) || isProviderUnavailable(provider, domesticOnly)) {
    return null
  }

  const effectiveModels = getEffectiveSavedModels(provider).filter((m) =>
    isModelAllowed(m.id, m.displayName, domesticOnly),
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

  if (legacyPrimary && isModelAllowed(legacyPrimary, undefined, domesticOnly)) {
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
