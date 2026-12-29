import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AIProvider } from '@beecount/api-client'

import {
  AI_PROVIDER_PRESETS,
  ALL_PRESET_TEMPLATES,
  CUSTOM_PROVIDER_TEMPLATE,
  DOMESTIC_PROVIDER_TEMPLATES,
  INTERNATIONAL_PROVIDER_TEMPLATES,
  ON_DEVICE_PROVIDER_ID,
  getEffectiveSavedModels,
  getVisibleProviderTemplates,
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

describe('AI provider templates catalog (6 domestic + 5 international)', () => {
  it('contains exact 6 domestic + 5 international = 11 mainstream presets plus custom', () => {
    const domesticIds = [
      'deepseek',
      'aliyun_bailian',
      'siliconflow',
      'zhipu_glm',
      'kimi',
      'volcengine_ark',
    ]
    const internationalIds = [
      'openai',
      'gemini',
      'openrouter',
      'xai',
      'groq',
    ]

    expect(DOMESTIC_PROVIDER_TEMPLATES.map((p) => p.id)).toEqual(domesticIds)
    expect(DOMESTIC_PROVIDER_TEMPLATES.every((p) => p.region === 'domestic')).toBe(true)

    expect(INTERNATIONAL_PROVIDER_TEMPLATES.map((p) => p.id)).toEqual(internationalIds)
    expect(INTERNATIONAL_PROVIDER_TEMPLATES.every((p) => p.region === 'international')).toBe(true)

    expect(ALL_PRESET_TEMPLATES).toHaveLength(11)
    expect(AI_PROVIDER_PRESETS.map((p) => p.id)).toEqual([...domesticIds, ...internationalIds])

    for (const removed of ['anthropic', 'baidu_qianfan', 'tencent_hunyuan', 'xfyun_spark']) {
      expect(ALL_PRESET_TEMPLATES.some((p) => p.id === removed)).toBe(false)
    }

    expect(CUSTOM_PROVIDER_TEMPLATE.id).toBe('custom')
    expect(CUSTOM_PROVIDER_TEMPLATE.isCustom).toBe(true)
  })

  it('ships all 11 official SVG icon files matching template logoPath (and no anthropic.svg)', () => {
    const publicDir = resolve(__dirname, '../../public')
    for (const tpl of ALL_PRESET_TEMPLATES) {
      expect(tpl.logoPath).toBe(`/icons/ai/${tpl.id}.svg`)
      const diskPath = resolve(publicDir, tpl.logoPath!.replace(/^\/+/, ''))
      expect(existsSync(diskPath), `missing icon ${diskPath}`).toBe(true)
    }
    expect(existsSync(resolve(publicDir, 'icons/ai/anthropic.svg'))).toBe(false)
  })

  it('filters visible templates by domesticOnly flag', () => {
    expect(getVisibleProviderTemplates(false)).toHaveLength(11)
    expect(getVisibleProviderTemplates(true)).toHaveLength(6)
    expect(getVisibleProviderTemplates(true).map((p) => p.id)).toEqual(
      DOMESTIC_PROVIDER_TEMPLATES.map((p) => p.id),
    )
  })

  it('has zero disallowed international brands across domestic presets and custom', () => {
    for (const tpl of [...DOMESTIC_PROVIDER_TEMPLATES, CUSTOM_PROVIDER_TEMPLATE]) {
      expect(isDisallowedBrand(tpl.id)).toBe(false)
      expect(isDisallowedBrand(tpl.name)).toBe(false)
      expect(isDisallowedBrand(tpl.subtitle)).toBe(false)
      expect(isDisallowedEndpoint(tpl.baseUrl, true)).toBe(false)
      for (const kw of tpl.searchKeywords) {
        expect(isDisallowedBrand(kw)).toBe(false)
      }
      for (const model of tpl.suggestedModels) {
        expect(isModelAllowed(model.id, model.displayName, true)).toBe(true)
      }
    }
  })

  it('uses zhipu protocol only for zhipu_glm and standardChat for all others', () => {
    for (const tpl of ALL_PRESET_TEMPLATES) {
      if (tpl.id === 'zhipu_glm') {
        expect(tpl.protocol).toBe('zhipu')
      } else {
        expect(tpl.protocol).toBe('standardChat')
      }
    }
  })

  it('matches search queries by name, keyword, and host for domestic & international presets', () => {
    const bailian = ALL_PRESET_TEMPLATES.find((p) => p.id === 'aliyun_bailian')!
    expect(matchesTemplateQuery(bailian, '千问')).toBe(true)
    expect(matchesTemplateQuery(bailian, 'dashscope')).toBe(true)
    expect(matchesTemplateQuery(bailian, 'deepseek')).toBe(false)

    const xai = ALL_PRESET_TEMPLATES.find((p) => p.id === 'xai')!
    expect(matchesTemplateQuery(xai, 'grok')).toBe(true)
    expect(matchesTemplateQuery(xai, 'api.x.ai')).toBe(true)
  })
})

describe('resolveProviderTemplate & isOnDeviceProvider', () => {
  it('resolves template by templateId, preset id, or baseUrl host for all 11 presets', () => {
    expect(resolveProviderTemplate({ id: 'p1', templateId: 'kimi', baseUrl: '' })?.id).toBe('kimi')
    expect(resolveProviderTemplate({ id: 'zhipu_glm', baseUrl: '' })?.id).toBe('zhipu_glm')
    expect(resolveProviderTemplate({ id: 'openai', baseUrl: '' })?.id).toBe('openai')
    expect(
      resolveProviderTemplate({ id: 'p2', baseUrl: 'https://api.deepseek.com/v1' })?.id,
    ).toBe('deepseek')
    expect(
      resolveProviderTemplate({ id: 'p3', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3' })?.id,
    ).toBe('volcengine_ark')
    expect(
      resolveProviderTemplate({ id: 'p4', baseUrl: 'https://api.openai.com/v1' })?.id,
    ).toBe('openai')
    expect(
      resolveProviderTemplate({
        id: 'p5',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      })?.id,
    ).toBe('gemini')
    expect(
      resolveProviderTemplate({ id: 'p6', baseUrl: 'https://openrouter.ai/api/v1' })?.id,
    ).toBe('openrouter')
    expect(
      resolveProviderTemplate({ id: 'p7', baseUrl: 'https://api.x.ai/v1' })?.id,
    ).toBe('xai')
    expect(
      resolveProviderTemplate({ id: 'p8', baseUrl: 'https://api.groq.com/openai/v1' })?.id,
    ).toBe('groq')
    expect(resolveProviderTemplate({ id: 'p9', baseUrl: 'https://api.max.ai/v1' })).toBeNull()
    expect(resolveProviderTemplate({ id: 'p10', baseUrl: 'https://self-hosted.local/v1' })).toBeNull()
  })

  it('identifies on-device provider by id or protocol', () => {
    expect(isOnDeviceProvider({ id: ON_DEVICE_PROVIDER_ID })).toBe(true)
    expect(isOnDeviceProvider({ id: 'local_1', protocol: 'onDevice' })).toBe(true)
    expect(isOnDeviceProvider({ id: 'deepseek', protocol: 'standardChat' })).toBe(false)
  })
})

describe('dynamic regional compliance helpers (domesticOnly=false vs true)', () => {
  it('allows all 11 providers & international models by default (domesticOnly=false)', () => {
    for (const tpl of ALL_PRESET_TEMPLATES) {
      const provider: AIProvider = {
        id: tpl.id,
        name: tpl.name,
        templateId: tpl.id,
        baseUrl: tpl.baseUrl,
        apiKey: 'sk-test',
        textModel: tpl.defaultTextModel,
        visionModel: tpl.defaultVisionModel,
        audioModel: tpl.defaultAudioModel,
        savedModels: [...tpl.suggestedModels],
      }
      expect(isProviderUnavailable(provider)).toBe(false)
      expect(isProviderUnavailable(provider, false)).toBe(false)
      expect(isDisallowedEndpoint(tpl.baseUrl)).toBe(false)
      for (const m of tpl.suggestedModels) {
        expect(isModelAllowed(m.id, m.displayName)).toBe(true)
      }
    }
    const raw = 'Upstream error from api.openai.com: invalid gpt-4o key'
    expect(sanitizeDiagnosticError(raw)).toBe(raw)
  })

  it('blocks all international brands, models, and hosts when domesticOnly=true (including anthropic/claude)', () => {
    expect(isDisallowedBrand('OpenAI')).toBe(true)
    expect(isDisallowedBrand('ChatGPT')).toBe(true)
    expect(isDisallowedBrand('Anthropic')).toBe(true)
    expect(isDisallowedBrand('Claude')).toBe(true)
    expect(isDisallowedBrand('xAI')).toBe(true)
    expect(isDisallowedBrand('Groq')).toBe(true)
    expect(isDisallowedBrand('max.ai')).toBe(false)

    for (const modelId of [
      'gpt-4o',
      'gpt-4o-mini',
      'gpt-oss',
      'gpt-oss-120b',
      'whisper-1',
      'claude-sonnet-4-5',
      'anthropic/claude-3.7-sonnet',
      'gemini-2.5-pro',
      'grok-3-mini',
      'xai/model',
      'groq/llama',
    ]) {
      expect(isModelAllowed(modelId, undefined, true), modelId).toBe(false)
    }

    for (const host of [
      'https://api.openai.com/v1',
      'https://api.anthropic.com/v1',
      'https://generativelanguage.googleapis.com/v1beta/openai',
      'https://openrouter.ai/api/v1',
      'https://api.x.ai/v1',
      'https://api.groq.com/openai/v1',
    ]) {
      expect(isDisallowedEndpoint(host, true), host).toBe(true)
    }

    expect(isModelAllowed('deepseek-chat', 'DeepSeek Chat', true)).toBe(true)
    expect(isModelAllowed('qwen-plus', 'Qwen Plus', true)).toBe(true)
    expect(isDisallowedEndpoint('https://api.deepseek.com', true)).toBe(false)
    expect(isDisallowedEndpoint('https://api.max.ai/v1', true)).toBe(false)

    for (const tpl of INTERNATIONAL_PROVIDER_TEMPLATES) {
      const provider: AIProvider = {
        id: tpl.id,
        name: tpl.name,
        templateId: tpl.id,
        baseUrl: tpl.baseUrl,
        apiKey: 'sk-123',
        textModel: tpl.defaultTextModel,
        savedModels: [...tpl.suggestedModels],
      }
      expect(isProviderUnavailable(provider, true), tpl.id).toBe(true)
    }
    expect(
      isProviderUnavailable(
        { id: 'anthropic', name: 'Claude', baseUrl: 'https://api.anthropic.com/v1' },
        true,
      ),
    ).toBe(true)
    expect(
      isProviderUnavailable(
        { id: 'ds', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com', textModel: 'deepseek-chat' },
        true,
      ),
    ).toBe(false)
    expect(
      isProviderUnavailable(
        { id: ON_DEVICE_PROVIDER_ID, name: 'BeeCount', protocol: 'onDevice' },
        true,
      ),
    ).toBe(false)

    const raw =
      'Upstream error from https://api.openai.com, https://api.anthropic.com, https://api.x.ai, https://api.groq.com: invalid gpt-4o / claude-sonnet-4-5 / gemini-2.5-flash / grok-3-mini key'
    const clean = sanitizeDiagnosticError(raw, true)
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

  it('infers fixedOn, effortLevels, toggle, and unsupported for domestic & international models', () => {
    expect(inferThinkingControl(null, 'deepseek-reasoner').control).toBe('fixedOn')
    expect(inferThinkingControl(null, 'deepseek-r1').control).toBe('fixedOn')
    expect(inferThinkingControl(null, 'qwq-32b').control).toBe('fixedOn')
    expect(inferThinkingControl(null, 'my-model-thinking').control).toBe('fixedOn')

    for (const m of ['o1', 'o1-mini', 'o3', 'o3-mini', 'o4-mini', 'openai/o4-mini', 'gpt-5', 'grok-3-mini']) {
      expect(inferThinkingControl(null, m), m).toEqual({
        control: 'effortLevels',
        efforts: ['low', 'high'],
      })
    }

    for (const m of [
      'deepseek-chat',
      'qwen-plus',
      'Qwen/Qwen3-8B',
      'glm-4.5-flash',
      'kimi-k2.5',
      'doubao-seed-1.6',
      'hunyuan-t1',
      'ernie-x1',
      'gemini-2.5-flash',
      'gemini-2.5-pro',
      'claude-3-7-sonnet-20250219',
      'anthropic/claude-3.7-sonnet',
      'claude-sonnet-4-5',
      'claude-opus-4-1',
    ]) {
      expect(inferThinkingControl(null, m).control, m).toBe('toggle')
    }

    for (const m of ['glm-4-flash', 'qwen-turbo', 'gpt-4o-mini', 'llama-3.3-70b-versatile', 'audio1', 'pro1']) {
      expect(inferThinkingControl(null, m).control, m).toBe('unsupported')
    }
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
  const openai: AIProvider = {
    id: 'openai',
    name: 'OpenAI',
    templateId: 'openai',
    apiKey: 'sk-x',
    baseUrl: 'https://api.openai.com/v1',
    textModel: 'gpt-4o-mini',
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

  it('allows international providers when domesticOnly=false and blocks them when domesticOnly=true', () => {
    const cfgOnDevice = {
      providers: [zhipu, onDevice],
      binding: { chatProviderId: ON_DEVICE_PROVIDER_ID, textProviderId: 'zhipu_glm' },
    }
    expect(resolveActiveSceneSelection(cfgOnDevice, 'chat')).toBeNull()
    expect(resolveActiveSceneSelection(cfgOnDevice, 'text')?.provider.id).toBe('zhipu_glm')

    const cfgIntl = {
      providers: [zhipu, openai],
      binding: { chatProviderId: 'openai' },
    }
    expect(resolveActiveSceneSelection(cfgIntl, 'chat', false)?.provider.id).toBe('openai')
    expect(resolveActiveSceneSelection(cfgIntl, 'chat', false)?.modelId).toBe('gpt-4o-mini')
    expect(resolveActiveSceneSelection(cfgIntl, 'chat', true)).toBeNull()
  })
})
