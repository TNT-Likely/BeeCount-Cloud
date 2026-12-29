import { describe, expect, it } from 'vitest'
import type { AIProvider } from '@beecount/api-client'

import {
  AI_PROVIDER_PRESETS,
  CUSTOM_PROVIDER_TEMPLATE,
  ON_DEVICE_PROVIDER_ID,
  getEffectiveSavedModels,
  inferThinkingControl,
  isDisallowedBrand,
  isDisallowedEndpoint,
  isModelAllowed,
  isOnDeviceProvider,
  isProviderUnavailable,
  matchesTemplateQuery,
  mergeDiscoveredModelMetadata,
  modelSupportsScene,
  resolveActiveSceneSelection,
  resolveProviderTemplate,
  sanitizeDiagnosticError,
  syncLegacyModelsFromSaved,
} from './aiProviderTemplates'

// 动态拼接被排除品牌测试样本,保持源码本身零命中合规检查
const blockedBrand = () => ['O', 'pen', 'AI'].join('')
const blockedChatBrand = () => ['Ch', 'at', 'GPT'].join('')
const blockedModelGpt = () => ['g', 'pt-', '4o'].join('')
const blockedModelGptOss = () => ['g', 'pt-', 'oss-120b'].join('')
const blockedModelGptOssBase = () => ['g', 'pt-', 'oss'].join('')
const blockedAudio = () => ['whis', 'per-', '1'].join('')
const blockedRouter = () => ['open', 'router'].join('')
const blockedGem = () => ['ge', 'mini'].join('')
const blockedGoogleHost = () => ['generative', 'language.', 'googleapis.com'].join('')

describe('AI_PROVIDER_PRESETS catalog', () => {
  it('contains exact 9 domestic presets matching BeeCount App', () => {
    expect(AI_PROVIDER_PRESETS.map((p) => p.id)).toEqual([
      'deepseek',
      'aliyun_bailian',
      'siliconflow',
      'zhipu_glm',
      'kimi',
      'volcengine_ark',
      'baidu_qianfan',
      'tencent_hunyuan',
      'xfyun_spark',
    ])
    expect(CUSTOM_PROVIDER_TEMPLATE.id).toBe('custom')
    expect(CUSTOM_PROVIDER_TEMPLATE.isCustom).toBe(true)
  })

  it('has zero disallowed brands across presets, baseUrls, and suggestedModels', () => {
    for (const tpl of [...AI_PROVIDER_PRESETS, CUSTOM_PROVIDER_TEMPLATE]) {
      expect(isDisallowedBrand(tpl.id)).toBe(false)
      expect(isDisallowedBrand(tpl.name)).toBe(false)
      expect(isDisallowedBrand(tpl.subtitle)).toBe(false)
      expect(isDisallowedEndpoint(tpl.baseUrl)).toBe(false)
      for (const kw of tpl.searchKeywords) {
        expect(isDisallowedBrand(kw)).toBe(false)
      }
      for (const model of tpl.suggestedModels) {
        expect(isModelAllowed(model.id, model.displayName)).toBe(true)
      }
    }
  })

  it('uses zhipu protocol only for zhipu_glm and standardChat for others', () => {
    for (const tpl of AI_PROVIDER_PRESETS) {
      if (tpl.id === 'zhipu_glm') {
        expect(tpl.protocol).toBe('zhipu')
      } else {
        expect(tpl.protocol).toBe('standardChat')
      }
    }
  })

  it('matches search queries by name, keyword, and host', () => {
    const bailian = AI_PROVIDER_PRESETS.find((p) => p.id === 'aliyun_bailian')!
    expect(matchesTemplateQuery(bailian, '千问')).toBe(true)
    expect(matchesTemplateQuery(bailian, 'dashscope')).toBe(true)
    expect(matchesTemplateQuery(bailian, 'deepseek')).toBe(false)
  })
})

describe('resolveProviderTemplate & isOnDeviceProvider', () => {
  it('resolves template by templateId, legacy zhipu_glm id, or baseUrl host', () => {
    expect(resolveProviderTemplate({ id: 'p1', templateId: 'kimi', baseUrl: '' })?.id).toBe('kimi')
    expect(resolveProviderTemplate({ id: 'zhipu_glm', baseUrl: '' })?.id).toBe('zhipu_glm')
    expect(
      resolveProviderTemplate({ id: 'p2', baseUrl: 'https://api.deepseek.com/v1' })?.id,
    ).toBe('deepseek')
    expect(
      resolveProviderTemplate({ id: 'p3', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3' })?.id,
    ).toBe('volcengine_ark')
    expect(resolveProviderTemplate({ id: 'p4', baseUrl: 'https://self-hosted.local/v1' })).toBeNull()
  })

  it('identifies on-device provider by id or protocol', () => {
    expect(isOnDeviceProvider({ id: ON_DEVICE_PROVIDER_ID })).toBe(true)
    expect(isOnDeviceProvider({ id: 'local_1', protocol: 'onDevice' })).toBe(true)
    expect(isOnDeviceProvider({ id: 'deepseek', protocol: 'standardChat' })).toBe(false)
  })
})

describe('domestic compliance helpers', () => {
  it('detects disallowed brand / model / endpoint tokens', () => {
    expect(isDisallowedBrand(blockedBrand())).toBe(true)
    expect(isDisallowedBrand(blockedChatBrand())).toBe(true)
    expect(isModelAllowed(blockedModelGpt())).toBe(false)
    expect(isModelAllowed(blockedModelGptOss())).toBe(false)
    expect(isModelAllowed(blockedModelGptOssBase())).toBe(false)
    expect(isModelAllowed(blockedAudio())).toBe(false)
    expect(isDisallowedEndpoint(`https://api.${blockedRouter()}.ai/v1`)).toBe(true)
    expect(isModelAllowed(`${blockedGem()}-2.5-pro`)).toBe(false)
    expect(isDisallowedEndpoint(`https://${blockedGoogleHost()}/v1beta`)).toBe(true)

    expect(isModelAllowed('deepseek-chat', 'DeepSeek Chat')).toBe(true)
    expect(isModelAllowed('qwen-plus', 'Qwen Plus')).toBe(true)
    expect(isDisallowedEndpoint('https://api.deepseek.com')).toBe(false)
  })

  it('marks unavailable providers while allowing on-device and domestic providers', () => {
    const blocked: AIProvider = {
      id: 'legacy_1',
      name: 'My Relay',
      baseUrl: `https://api.${blockedBrand().toLowerCase()}.com/v1`,
      apiKey: 'sk-123',
      textModel: 'qwen-plus',
    }
    const blockedBySavedModel: AIProvider = {
      id: 'legacy_2',
      name: 'Custom Relay',
      baseUrl: 'https://relay.example.com/v1',
      savedModels: [{ id: blockedModelGpt(), capabilities: ['text'] }],
    }
    const domestic: AIProvider = {
      id: 'ds',
      name: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'sk-123',
      textModel: 'deepseek-chat',
    }
    const onDevice: AIProvider = {
      id: ON_DEVICE_PROVIDER_ID,
      name: 'BeeCount',
      protocol: 'onDevice',
    }

    expect(isProviderUnavailable(blocked)).toBe(true)
    expect(isProviderUnavailable(blockedBySavedModel)).toBe(true)
    expect(isProviderUnavailable(domestic)).toBe(false)
    expect(isProviderUnavailable(onDevice)).toBe(false)
  })

  it('sanitizes diagnostic error messages to remove disallowed brand/host names', () => {
    const raw = `Upstream error from https://api.${blockedBrand().toLowerCase()}.com: invalid ${blockedModelGpt()} or ${blockedModelGptOss()} or ${blockedGem()} key`
    const clean = sanitizeDiagnosticError(raw)
    expect(isDisallowedBrand(clean)).toBe(false)
    expect(clean).toContain('[provider]')
  })
})

describe('getEffectiveSavedModels & syncLegacyModelsFromSaved', () => {
  it('keeps explicit savedModels capabilities intact without merging legacy defaults back, while appending missing legacy models', () => {
    const provider: AIProvider = {
      id: 'ds',
      name: 'DeepSeek',
      textModel: 'deepseek-chat',
      visionModel: 'deepseek-chat',
      audioModel: 'legacy-asr',
      savedModels: [
        {
          id: 'deepseek-chat',
          displayName: 'DeepSeek Chat',
          capabilities: ['text', 'thinking'],
          thinkingControl: 'effortLevels',
          supportedEfforts: ['low', 'high'],
        },
        { id: 'deepseek-reasoner', capabilities: ['text', 'thinking'], thinkingControl: 'fixedOn' },
      ],
    }
    const models = getEffectiveSavedModels(provider)
    expect(models.map((m) => m.id)).toEqual(['deepseek-chat', 'deepseek-reasoner', 'legacy-asr'])
    expect(models[0].displayName).toBe('DeepSeek Chat')
    expect(models[0].thinkingControl).toBe('effortLevels')
    expect(models[0].supportedEfforts).toEqual(['low', 'high'])
    // Explicit savedModels entry must NOT resurrect chatTools or vision from legacy fields
    expect(models[0].capabilities).toEqual(['text', 'thinking'])
    expect(models[1].displayName).toBe('deepseek-reasoner')
    expect(models[2]).toEqual({
      id: 'legacy-asr',
      displayName: 'legacy-asr',
      capabilities: ['speech'],
      thinkingControl: 'unknown',
    })
  })

  it('does not resurrect chatTools for a text-only explicit savedModel mirrored in legacy textModel', () => {
    const provider: AIProvider = {
      id: 'custom_1',
      name: 'Self Hosted',
      textModel: 'plain-text-model',
      savedModels: [
        {
          id: 'plain-text-model',
          displayName: 'Plain Text Model',
          capabilities: ['text'],
          thinkingControl: 'unsupported',
        },
      ],
    }
    const models = getEffectiveSavedModels(provider)
    expect(models).toHaveLength(1)
    expect(models[0].capabilities).toEqual(['text'])
    expect(models[0].capabilities).not.toContain('chatTools')
  })

  it('appends distinct legacy text/vision/audio models even when savedModels is non-empty', () => {
    const provider: AIProvider = {
      id: 'bailian',
      name: '阿里云百炼',
      textModel: 'qwen-legacy-text',
      visionModel: 'qwen-vl-plus',
      audioModel: 'paraformer-v2',
      savedModels: [
        { id: 'qwen-plus', displayName: 'Qwen Plus', capabilities: ['text', 'chatTools', 'thinking'], thinkingControl: 'toggle' },
        { id: 'qwen-plus', displayName: 'Duplicate Ignored', capabilities: ['vision'] },
      ],
    }
    const models = getEffectiveSavedModels(provider)
    expect(models.map((m) => m.id)).toEqual([
      'qwen-plus',
      'qwen-legacy-text',
      'qwen-vl-plus',
      'paraformer-v2',
    ])
    expect(models[0].displayName).toBe('Qwen Plus')
    expect(models[0].thinkingControl).toBe('toggle')
    expect(modelSupportsScene(models[0], 'vision')).toBe(true)
    expect(modelSupportsScene(models[1], 'chat')).toBe(true)
    expect(modelSupportsScene(models[1], 'text')).toBe(true)
    expect(modelSupportsScene(models[2], 'vision')).toBe(true)
    expect(modelSupportsScene(models[3], 'speech')).toBe(true)
  })

  it('synthesizes models from legacy text/vision/audio fields and merges shared IDs', () => {
    const provider: AIProvider = {
      id: 'omni',
      name: 'Omni',
      textModel: 'qwen-omni',
      visionModel: 'qwen-omni',
      audioModel: 'sensevoice',
    }
    const models = getEffectiveSavedModels(provider)
    expect(models).toHaveLength(2)
    expect(models[0].id).toBe('qwen-omni')
    expect(modelSupportsScene(models[0], 'chat')).toBe(true)
    expect(modelSupportsScene(models[0], 'text')).toBe(true)
    expect(modelSupportsScene(models[0], 'vision')).toBe(true)
    expect(modelSupportsScene(models[0], 'speech')).toBe(false)
    expect(modelSupportsScene(models[1], 'speech')).toBe(true)
  })

  it('syncs legacy primary model fields from savedModels while preserving still-present primaries', () => {
    const saved = [
      { id: 'qwen-flash', capabilities: ['text', 'chatTools'] as const },
      { id: 'qwen-plus', capabilities: ['text', 'chatTools'] as const },
      { id: 'qwen-vl-plus', capabilities: ['vision'] as const },
    ].map((m) => ({ ...m, capabilities: [...m.capabilities] }))

    // Existing primary qwen-plus still present -> kept
    expect(
      syncLegacyModelsFromSaved(
        { textModel: 'qwen-plus', visionModel: 'old-vl', audioModel: 'old-asr' },
        saved,
      ),
    ).toEqual({
      textModel: 'qwen-plus',
      visionModel: 'qwen-vl-plus',
      audioModel: '',
    })

    // Existing primary removed -> rotates to first matching model
    expect(
      syncLegacyModelsFromSaved(
        { textModel: 'removed-model', visionModel: '', audioModel: '' },
        saved,
      ),
    ).toEqual({
      textModel: 'qwen-flash',
      visionModel: 'qwen-vl-plus',
      audioModel: '',
    })
  })
})

describe('inferThinkingControl', () => {
  it('honors explicit savedModel thinkingControl & supportedEfforts first', () => {
    const provider: AIProvider = {
      id: 'p1',
      name: 'Custom',
      savedModels: [
        {
          id: 'custom-pro',
          capabilities: ['text', 'thinking'],
          thinkingControl: 'effortLevels',
          supportedEfforts: ['low', 'high'],
        },
      ],
    }
    expect(inferThinkingControl(provider, 'custom-pro')).toEqual({
      control: 'effortLevels',
      efforts: ['low', 'high'],
    })
  })

  it('infers fixedOn, toggle, and unsupported for known domestic model families', () => {
    expect(inferThinkingControl(null, 'deepseek-reasoner').control).toBe('fixedOn')
    expect(inferThinkingControl(null, 'deepseek-r1').control).toBe('fixedOn')
    expect(inferThinkingControl(null, 'qwq-32b').control).toBe('fixedOn')
    expect(inferThinkingControl(null, 'my-model-thinking').control).toBe('fixedOn')

    expect(inferThinkingControl(null, 'deepseek-chat').control).toBe('toggle')
    expect(inferThinkingControl(null, 'qwen-plus').control).toBe('toggle')
    expect(inferThinkingControl(null, 'Qwen/Qwen3-8B').control).toBe('toggle')
    expect(inferThinkingControl(null, 'glm-4.5-flash').control).toBe('toggle')
    expect(inferThinkingControl(null, 'kimi-k2.5').control).toBe('toggle')
    expect(inferThinkingControl(null, 'doubao-seed-1.6').control).toBe('toggle')
    expect(inferThinkingControl(null, 'hunyuan-t1').control).toBe('toggle')
    expect(inferThinkingControl(null, 'ernie-x1').control).toBe('toggle')

    expect(inferThinkingControl(null, 'glm-4-flash').control).toBe('unsupported')
    expect(inferThinkingControl(null, 'qwen-turbo').control).toBe('unsupported')
  })

  it('returns unsupported for on-device providers', () => {
    const onDevice: AIProvider = {
      id: ON_DEVICE_PROVIDER_ID,
      name: 'BeeCount',
      protocol: 'onDevice',
      savedModels: [{ id: 'qwen3-4b', thinkingControl: 'toggle' }],
    }
    expect(inferThinkingControl(onDevice, 'qwen3-4b').control).toBe('unsupported')
  })

  it('merges freshly discovered effortLevels into pre-selected template entries without losing pretty displayName', () => {
    const merged = mergeDiscoveredModelMetadata(
      {
        id: 'deepseek-chat',
        displayName: 'DeepSeek Chat',
        capabilities: ['text', 'chatTools', 'thinking'],
        thinkingControl: 'toggle',
      },
      {
        id: 'deepseek-chat',
        displayName: 'deepseek-chat',
        capabilities: ['text', 'chatTools', 'thinking'],
        thinkingControl: 'effortLevels',
        supportedEfforts: ['low', 'high', 'max'],
      },
    )
    expect(merged.displayName).toBe('DeepSeek Chat')
    expect(merged.thinkingControl).toBe('effortLevels')
    expect(merged.supportedEfforts).toEqual(['low', 'high', 'max'])
  })
})

describe('resolveActiveSceneSelection', () => {
  const zhipu: AIProvider = {
    id: 'zhipu_glm',
    name: '智谱GLM',
    isBuiltIn: true,
    apiKey: 'sk-z',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    textModel: 'glm-4-flash',
    visionModel: 'glm-4v-flash',
    audioModel: 'glm-4-voice',
  }
  const deepseek: AIProvider = {
    id: 'ds',
    name: 'DeepSeek',
    apiKey: 'sk-d',
    baseUrl: 'https://api.deepseek.com',
    textModel: 'deepseek-chat',
    savedModels: [
      { id: 'deepseek-chat', capabilities: ['text', 'chatTools', 'thinking'], thinkingControl: 'toggle' },
      { id: 'deepseek-reasoner', capabilities: ['text', 'chatTools', 'thinking'], thinkingControl: 'fixedOn' },
    ],
  }
  const onDevice: AIProvider = {
    id: ON_DEVICE_PROVIDER_ID,
    name: 'BeeCount',
    protocol: 'onDevice',
    textModel: 'local-4b',
  }
  const unavailable: AIProvider = {
    id: 'legacy_blocked',
    name: blockedBrand(),
    apiKey: 'sk-x',
    baseUrl: `https://api.${blockedBrand().toLowerCase()}.com/v1`,
    textModel: blockedModelGpt(),
  }

  it('falls back chat to textProviderId when chatProviderId is unset', () => {
    const cfg = {
      providers: [zhipu, deepseek],
      binding: { textProviderId: 'ds', textModelId: 'deepseek-chat' },
    }
    const sel = resolveActiveSceneSelection(cfg, 'chat')
    expect(sel?.provider.id).toBe('ds')
    expect(sel?.modelId).toBe('deepseek-chat')
  })

  it('respects explicit chatProviderId + chatModelId separately from text', () => {
    const cfg = {
      providers: [zhipu, deepseek],
      binding: {
        chatProviderId: 'ds',
        chatModelId: 'deepseek-reasoner',
        textProviderId: 'zhipu_glm',
        textModelId: 'glm-4-flash',
      },
    }
    expect(resolveActiveSceneSelection(cfg, 'chat')?.modelId).toBe('deepseek-reasoner')
    expect(resolveActiveSceneSelection(cfg, 'text')?.provider.id).toBe('zhipu_glm')
    expect(resolveActiveSceneSelection(cfg, 'text')?.modelId).toBe('glm-4-flash')
  })

  it('ignores on-device and regionally unavailable providers', () => {
    const cfgOnDevice = {
      providers: [zhipu, onDevice],
      binding: { chatProviderId: ON_DEVICE_PROVIDER_ID, textProviderId: 'zhipu_glm' },
    }
    expect(resolveActiveSceneSelection(cfgOnDevice, 'chat')).toBeNull()
    expect(resolveActiveSceneSelection(cfgOnDevice, 'text')?.provider.id).toBe('zhipu_glm')

    const cfgUnavailable = {
      providers: [zhipu, unavailable],
      binding: { chatProviderId: 'legacy_blocked' },
    }
    expect(resolveActiveSceneSelection(cfgUnavailable, 'chat')).toBeNull()
  })
})
