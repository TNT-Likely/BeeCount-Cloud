import { describe, expect, it, vi } from 'vitest'

import {
  applyDeleteFallback,
  capabilitiesBoundTo,
  mergeAiConfig,
  pruneStaleSceneBindings,
} from './aiConfigMerge'
import { MODEL_CATALOG_CACHE_KEY } from '../components/ai-config/ModelDiscoveryDialog'
import {
  isPresetBaseUrlLocked,
  resolveSavedModelDisplay,
} from '../components/ai-config/ProviderEditDialog'
import {
  ALL_PRESET_TEMPLATES,
  CUSTOM_PROVIDER_TEMPLATE,
} from './aiProviderTemplates'
import { clearUserScopedStorage } from '../App'

describe('mergeAiConfig', () => {
  it('returns providers/binding defaults when current and patch are both empty;does NOT default mobile-only fields', () => {
    const next = mergeAiConfig(null, {}) as Record<string, any>
    expect(next.providers).toEqual([])
    expect(next.binding).toEqual({})
    // 关键回归:不给 mobile-only 字段写默认 — 否则会清掉 mobile 端真实值
    expect(next.custom_prompt).toBeUndefined()
    expect(next.strategy).toBeUndefined()
    expect(next.bill_extraction_enabled).toBeUndefined()
    expect(next.use_vision).toBeUndefined()
  })

  it('does NOT wipe mobile-only fields when patching providers (regression test)', () => {
    // 模拟 mobile 刚 push 的 ai_config(server 返给 web),web 再加个 provider
    const current = {
      providers: [],
      binding: {},
      custom_prompt: 'mobile 设的 prompt',
      strategy: 'cloud_first',
      bill_extraction_enabled: true,
      use_vision: true,
    }
    const next = mergeAiConfig(current, {
      providers: [{ id: 'a', name: 'A' }],
    })
    expect(next.providers).toHaveLength(1)
    // 这些字段必须原样保留 — 否则 PATCH 后 mobile 会被覆盖成空
    expect(next.custom_prompt).toBe('mobile 设的 prompt')
    expect(next.strategy).toBe('cloud_first')
    expect(next.bill_extraction_enabled).toBe(true)
    expect(next.use_vision).toBe(true)
  })

  it('does NOT add empty string for missing custom_prompt (would wipe mobile)', () => {
    // 关键场景:current 完全没 custom_prompt 字段(server 此前没存过)
    const current = { providers: [], binding: {} }
    const next = mergeAiConfig(current, { providers: [{ id: 'a', name: 'A' }] }) as Record<string, any>
    // 输出不应该有 custom_prompt: '' — 否则 mobile applyFromServer 会写空
    expect('custom_prompt' in next).toBe(false)
    expect('strategy' in next).toBe(false)
    expect('bill_extraction_enabled' in next).toBe(false)
    expect('use_vision' in next).toBe(false)
  })

  it('preserves current binding / custom_prompt when patching only providers', () => {
    const current = {
      providers: [{ id: 'a', name: 'A', createdAt: '2026-01-01T00:00:00.000Z' }],
      binding: { textProviderId: 'a' },
      custom_prompt: 'hello',
      strategy: 'fast',
      bill_extraction_enabled: true,
      use_vision: true,
    }
    const next = mergeAiConfig(current, {
      providers: [
        { id: 'a', name: 'A', createdAt: '2026-01-01T00:00:00.000Z' },
        { id: 'b', name: 'B', createdAt: '2026-02-01T00:00:00.000Z' },
      ],
    }) as Record<string, any>
    expect(next.providers).toHaveLength(2)
    expect(next.binding).toEqual({ textProviderId: 'a' })
    expect(next.custom_prompt).toBe('hello')
    expect(next.strategy).toBe('fast')
    expect(next.bill_extraction_enabled).toBe(true)
    expect(next.use_vision).toBe(true)
  })

  it('explicit patch field still overrides current', () => {
    const current = { providers: [], binding: {}, custom_prompt: 'old' }
    const next = mergeAiConfig(current, { custom_prompt: 'new' }) as Record<string, any>
    expect(next.custom_prompt).toBe('new')
  })

  it('replaces binding and providers together when both in patch', () => {
    const current = {
      providers: [{ id: 'a', name: 'A' }],
      binding: { textProviderId: 'a' },
      custom_prompt: 'kept',
    }
    const next = mergeAiConfig(current, {
      providers: [{ id: 'b', name: 'B' }],
      binding: { textProviderId: 'b', visionProviderId: 'b' },
    })
    expect(next.providers).toEqual([{ id: 'b', name: 'B' }])
    expect(next.binding).toEqual({ textProviderId: 'b', visionProviderId: 'b' })
    expect(next.custom_prompt).toBe('kept')
  })

  it('passes through unknown future fields from current', () => {
    // 模拟 mobile 加了新字段 future_flag,server 同步给 web,
    // web 改 providers 时该字段不应该被吹掉
    const current = {
      providers: [],
      binding: {},
      custom_prompt: '',
      future_flag: 'experimental',
      another_unknown: { nested: true },
    }
    const next: any = mergeAiConfig(current, { providers: [{ id: 'x', name: 'X' }] })
    expect(next.future_flag).toBe('experimental')
    expect(next.another_unknown).toEqual({ nested: true })
    expect(next.providers).toHaveLength(1)
  })

  it('does NOT inject default thinking when patch.thinking is undefined, and preserves existing thinking', () => {
    const withoutThinking = mergeAiConfig({ providers: [], binding: {} }, { providers: [{ id: 'a', name: 'A' }] }) as Record<string, any>
    expect('thinking' in withoutThinking).toBe(false)

    const withThinking = mergeAiConfig(
      {
        providers: [],
        binding: {},
        thinking: { thinkingMode: 'on', bookkeepingThinkingMode: 'off' },
      },
      { providers: [{ id: 'a', name: 'A' }] },
    )
    expect(withThinking.thinking).toEqual({
      thinkingMode: 'on',
      bookkeepingThinkingMode: 'off',
    })
  })

  it('shallow-merges patch.thinking into existing thinking settings', () => {
    const next = mergeAiConfig(
      {
        providers: [],
        binding: {},
        thinking: { thinkingMode: 'followModel', bookkeepingThinkingMode: 'off' },
      },
      {
        thinking: { thinkingMode: 'on', thinkingEffort: 'max' },
      },
    )
    expect(next.thinking).toEqual({
      thinkingMode: 'on',
      thinkingEffort: 'max',
      bookkeepingThinkingMode: 'off',
    })
  })
})

describe('applyDeleteFallback', () => {
  const builtIn = { id: 'zhipu_glm', name: '智谱GLM', isBuiltIn: true }
  const custom1 = { id: 'cust1', name: 'Custom1' }
  const custom2 = { id: 'cust2', name: 'Custom2' }

  it('removes provider and falls back binding to zhipu_glm when bound', () => {
    const providers = [builtIn, custom1, custom2]
    const binding = { textProviderId: 'cust1', visionProviderId: 'cust1', speechProviderId: 'cust2' }
    const result = applyDeleteFallback(providers, binding, 'cust1')
    expect(result).not.toBeNull()
    expect(result!.providers).toHaveLength(2)
    expect(result!.providers.find((p) => p.id === 'cust1')).toBeUndefined()
    expect(result!.binding.textProviderId).toBe('zhipu_glm')
    expect(result!.binding.visionProviderId).toBe('zhipu_glm')
    // speech 没绑 cust1,应该保留 cust2
    expect(result!.binding.speechProviderId).toBe('cust2')
  })

  it('only removes provider when not bound (binding unchanged)', () => {
    const providers = [builtIn, custom1, custom2]
    const binding = { textProviderId: 'zhipu_glm', visionProviderId: 'zhipu_glm', speechProviderId: 'zhipu_glm' }
    const result = applyDeleteFallback(providers, binding, 'cust1')
    expect(result).not.toBeNull()
    expect(result!.providers).toHaveLength(2)
    expect(result!.binding).toEqual(binding)
  })

  it('returns null when target is built-in (hard refuse)', () => {
    const providers = [builtIn, custom1]
    const binding = { textProviderId: 'cust1' }
    const result = applyDeleteFallback(providers, binding, 'zhipu_glm')
    expect(result).toBeNull()
  })

  it('returns null when target id not found (defensive)', () => {
    const providers = [builtIn, custom1]
    const result = applyDeleteFallback(providers, {}, 'does_not_exist')
    expect(result).toBeNull()
  })

  it('handles 4-scene fallback including chatProviderId and clears stale *ModelId fields', () => {
    const providers = [builtIn, custom1, custom2]
    const binding = {
      chatProviderId: 'cust1',
      chatModelId: 'deepseek-reasoner',
      textProviderId: 'cust1',
      textModelId: 'deepseek-chat',
      visionProviderId: 'cust2',
      visionModelId: 'qwen-vl-plus',
      speechProviderId: 'cust1',
      speechModelId: 'sensevoice',
    }
    const result = applyDeleteFallback(providers, binding, 'cust1')
    expect(result).not.toBeNull()
    expect(result!.binding.chatProviderId).toBe('zhipu_glm')
    expect(result!.binding.chatModelId).toBeUndefined()
    expect(result!.binding.textProviderId).toBe('zhipu_glm')
    expect(result!.binding.textModelId).toBeUndefined()
    expect(result!.binding.speechProviderId).toBe('zhipu_glm')
    expect(result!.binding.speechModelId).toBeUndefined()
    // vision 绑定在 cust2,保持 provider + model 不变
    expect(result!.binding.visionProviderId).toBe('cust2')
    expect(result!.binding.visionModelId).toBe('qwen-vl-plus')
  })

  it('clears providerId when built-in zhipu_glm is absent from remaining providers', () => {
    const providers = [custom1, custom2]
    const binding = { chatProviderId: 'cust1', chatModelId: 'model-a', textProviderId: 'cust2', textModelId: 'model-b' }
    const result = applyDeleteFallback(providers, binding, 'cust1')
    expect(result).not.toBeNull()
    expect(result!.binding.chatProviderId).toBeUndefined()
    expect(result!.binding.chatModelId).toBeUndefined()
    expect(result!.binding.textProviderId).toBe('cust2')
    expect(result!.binding.textModelId).toBe('model-b')
  })
})

describe('capabilitiesBoundTo', () => {
  it('returns empty when binding is null', () => {
    expect(capabilitiesBoundTo(null, 'x')).toEqual([])
  })

  it('returns capabilities matching providerId including chat', () => {
    const binding = {
      chatProviderId: 'a',
      textProviderId: 'a',
      visionProviderId: 'a',
      speechProviderId: 'b',
    }
    expect(capabilitiesBoundTo(binding, 'a')).toEqual(['chat', 'text', 'vision'])
    expect(capabilitiesBoundTo(binding, 'b')).toEqual(['speech'])
    expect(capabilitiesBoundTo(binding, 'c')).toEqual([])
  })
})

describe('pruneStaleSceneBindings', () => {
  it('prunes deleted or incompatible *ModelId for the updated provider while keeping valid bindings', () => {
    const providers = [
      {
        id: 'ds',
        name: 'DeepSeek',
        textModel: 'deepseek-chat',
        savedModels: [
          { id: 'deepseek-chat', capabilities: ['text' as const, 'chatTools' as const] },
          { id: 'vl-only', capabilities: ['vision' as const] },
        ],
      },
      {
        id: 'sf',
        name: '硅基流动',
        savedModels: [
          { id: 'FunAudioLLM/SenseVoiceSmall', capabilities: ['speech' as const] },
        ],
      },
    ]
    const binding = {
      chatProviderId: 'ds',
      chatModelId: 'deepseek-reasoner', // deleted from ds
      textProviderId: 'ds',
      textModelId: 'vl-only', // exists on ds, but no longer supports text
      visionProviderId: 'ds',
      visionModelId: 'vl-only', // valid
      speechProviderId: 'sf',
      speechModelId: 'removed-speech', // on sf, should stay when scoped to ds
    }

    const scoped = pruneStaleSceneBindings(providers, binding, 'ds')
    expect(scoped.chatProviderId).toBe('ds')
    expect(scoped.chatModelId).toBeUndefined()
    expect(scoped.textProviderId).toBe('ds')
    expect(scoped.textModelId).toBeUndefined()
    expect(scoped.visionProviderId).toBe('ds')
    expect(scoped.visionModelId).toBe('vl-only')
    expect(scoped.speechProviderId).toBe('sf')
    expect(scoped.speechModelId).toBe('removed-speech')

    const allPruned = pruneStaleSceneBindings(providers, binding)
    expect(allPruned.speechModelId).toBeUndefined()
  })

  it('does not prune on-device provider bindings and handles implicit built-in provider', () => {
    const providers = [
      {
        id: 'zhipu_glm',
        name: '智谱GLM',
        isBuiltIn: true,
        textModel: 'glm-4-flash',
        savedModels: [{ id: 'glm-4-flash', capabilities: ['text' as const, 'chatTools' as const] }],
      },
      {
        id: 'beecount_on_device',
        name: 'BeeCount',
        protocol: 'onDevice' as const,
      },
    ]
    const binding = {
      chatProviderId: 'beecount_on_device',
      chatModelId: 'local-4b',
      textModelId: 'glm-4.5-flash', // implicit zhipu_glm, deleted from zhipu_glm
    }
    const next = pruneStaleSceneBindings(providers, binding)
    expect(next.chatModelId).toBe('local-4b')
    expect(next.textModelId).toBeUndefined()
  })
})

describe('clearUserScopedStorage', () => {
  it('clears MODEL_CATALOG_CACHE_KEY and user-scoped keys while keeping global prefs', () => {
    const store = new Map<string, string>([
      [MODEL_CATALOG_CACHE_KEY, '{"ds:https://api.deepseek.com":{"models":[]}}'],
      ['beecount.active-ledger.u1', 'ledger-1'],
      ['beecount:web:txFilter:v1:u1:ledger-1', '{}'],
      ['beecount.theme', 'dark'],
    ])
    vi.stubGlobal('window', {
      localStorage: {
        get length() {
          return store.size
        },
        key: (index: number) => Array.from(store.keys())[index] ?? null,
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => {
          store.set(key, value)
        },
        removeItem: (key: string) => {
          store.delete(key)
        },
      },
    })
    try {
      clearUserScopedStorage('u1')
      expect(store.has(MODEL_CATALOG_CACHE_KEY)).toBe(false)
      expect(store.has('beecount.active-ledger.u1')).toBe(false)
      expect(store.has('beecount:web:txFilter:v1:u1:ledger-1')).toBe(false)
      expect(store.get('beecount.theme')).toBe('dark')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('resolveSavedModelDisplay', () => {
  it('shows international models normally when domesticOnly=false and masks them when domesticOnly=true', () => {
    const placeholder = '历史服务商配置'

    expect(
      resolveSavedModelDisplay({ id: 'gpt-4o-mini', displayName: 'GPT-4o mini' }, placeholder, false),
    ).toEqual({
      label: 'GPT-4o mini',
      subId: 'gpt-4o-mini',
      disallowed: false,
    })

    expect(
      resolveSavedModelDisplay({ id: 'gpt-oss-120b', displayName: 'OpenAI Proxy' }, placeholder, true),
    ).toEqual({
      label: placeholder,
      subId: null,
      disallowed: true,
    })

    expect(
      resolveSavedModelDisplay({ id: 'safe-alias', displayName: 'Claude Proxy' }, placeholder, true),
    ).toEqual({
      label: placeholder,
      subId: null,
      disallowed: true,
    })

    expect(
      resolveSavedModelDisplay({ id: 'deepseek-chat', displayName: 'DeepSeek Chat' }, placeholder, true),
    ).toEqual({
      label: 'DeepSeek Chat',
      subId: 'deepseek-chat',
      disallowed: false,
    })
  })
})

describe('isPresetBaseUrlLocked', () => {
  const deepseek = ALL_PRESET_TEMPLATES.find((t) => t.id === 'deepseek')!
  const openai = ALL_PRESET_TEMPLATES.find((t) => t.id === 'openai')!

  it('locks baseUrl when creating or editing an official preset template', () => {
    expect(isPresetBaseUrlLocked(null, deepseek)).toBe(true)
    expect(isPresetBaseUrlLocked(null, openai)).toBe(true)
    expect(
      isPresetBaseUrlLocked(
        {
          id: 'p1',
          name: 'DeepSeek',
          templateId: 'deepseek',
          baseUrl: 'https://api.deepseek.com/',
        },
        null,
      ),
    ).toBe(true)
    expect(
      isPresetBaseUrlLocked(
        { id: 'zhipu_glm', name: '智谱GLM', isBuiltIn: true, baseUrl: 'https://open.bigmodel.cn/api/paas/v4' },
        null,
      ),
    ).toBe(true)
  })

  it('keeps baseUrl editable for custom providers and legacy customized endpoints', () => {
    expect(isPresetBaseUrlLocked(null, CUSTOM_PROVIDER_TEMPLATE)).toBe(false)
    expect(isPresetBaseUrlLocked(null, null)).toBe(false)
    expect(
      isPresetBaseUrlLocked(
        {
          id: 'p2',
          name: 'DeepSeek 代理',
          templateId: 'deepseek',
          baseUrl: 'https://my-proxy.example.com/v1',
        },
        null,
      ),
    ).toBe(false)
    expect(
      isPresetBaseUrlLocked(
        {
          id: 'p3',
          name: 'Self Hosted',
          templateId: 'custom',
          baseUrl: 'https://self-hosted.example.com/v1',
        },
        null,
      ),
    ).toBe(false)
  })
})
