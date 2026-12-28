import { useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Loader2,
  Plus,
  Search,
  Sparkles,
  X,
} from 'lucide-react'

import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  useT,
} from '@beecount/ui'
import {
  ApiError,
  type AIModelCapability,
  type AIModelEntry,
  type AIProvider,
  type AIProviderProtocol,
  BUILTIN_PROVIDER_ID,
  type TestProviderCapability,
  type TestProviderErrorCode,
  type TestProviderResult,
  testProvider,
} from '@beecount/api-client'

import { useAuth } from '../../context/AuthContext'
import {
  type AIProviderTemplate,
  getEffectiveSavedModels,
  inferThinkingControl,
  isModelAllowed,
  isProviderUnavailable,
  modelSupportsScene,
  primaryCapabilityForModel,
  sanitizeDiagnosticError,
  syncLegacyModelsFromSaved,
} from '../../lib/aiProviderTemplates'

import { ModelDiscoveryDialog } from './ModelDiscoveryDialog'
import { formatTestErrorMessage, ProviderTestButton } from './ProviderTestButton'

interface Props {
  open: boolean
  /** null = 添加新 provider;有值 = 编辑现有 */
  initial: AIProvider | null
  /** 从模板库新建时传入,用于预填默认值 */
  template?: AIProviderTemplate | null
  saving?: boolean
  onClose: () => void
  onSave: (next: AIProvider) => Promise<void> | void
}

/**
 * 添加 / 编辑服务商 dialog —— 支持模板预填、多模型保存、检索模型、单模型测试、
 * 兼容主模型字段折叠及国内合规拦截提示。
 */
export function ProviderEditDialog({
  open,
  initial,
  template = null,
  saving = false,
  onClose,
  onSave,
}: Props) {
  const t = useT()
  const { token } = useAuth()
  const isEdit = initial !== null
  const isBuiltIn = initial?.isBuiltIn === true

  const [name, setName] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [templateId, setTemplateId] = useState<string | null | undefined>(undefined)
  const [protocol, setProtocol] = useState<AIProviderProtocol>('standardChat')
  const [savedModels, setSavedModels] = useState<AIModelEntry[]>([])
  const [textModel, setTextModel] = useState('')
  const [visionModel, setVisionModel] = useState('')
  const [audioModel, setAudioModel] = useState('')

  // 检索模型弹窗 & 快捷手动添加
  const [discoveryOpen, setDiscoveryOpen] = useState(false)
  const [manualOpen, setManualOpen] = useState(false)
  const [manualId, setManualId] = useState('')
  const [manualText, setManualText] = useState(true)
  const [manualVision, setManualVision] = useState(false)
  const [manualSpeech, setManualSpeech] = useState(false)
  const [manualThinking, setManualThinking] = useState(false)
  const [manualError, setManualError] = useState<string | null>(null)
  const [legacyExpanded, setLegacyExpanded] = useState(false)

  // 测试结果:按 legacy capability 与按 modelId 分别缓存
  const [testResults, setTestResults] = useState<Record<'text' | 'vision' | 'speech', TestProviderResult | null>>({
    text: null,
    vision: null,
    speech: null,
  })
  const [modelTestResults, setModelTestResults] = useState<Record<string, TestProviderResult>>({})
  const [runAllStatus, setRunAllStatus] = useState<'idle' | 'running'>('idle')

  // open 切换时重新初始化 form
  useEffect(() => {
    if (!open) return
    if (initial) {
      setName(initial.name ?? '')
      setApiKey(initial.apiKey ?? '')
      setBaseUrl(initial.baseUrl ?? '')
      setTemplateId(initial.templateId)
      setProtocol(
        initial.protocol ??
          (initial.id === BUILTIN_PROVIDER_ID ? 'zhipu' : 'standardChat'),
      )
      setSavedModels(getEffectiveSavedModels(initial))
      setTextModel(initial.textModel ?? '')
      setVisionModel(initial.visionModel ?? '')
      setAudioModel(initial.audioModel ?? '')
    } else if (template) {
      const clonedModels = template.suggestedModels.map((m) => ({
        ...m,
        capabilities: m.capabilities ? [...m.capabilities] : undefined,
        supportedEfforts: m.supportedEfforts ? [...m.supportedEfforts] : undefined,
      }))
      setName(template.isCustom ? '' : template.name)
      setApiKey('')
      setBaseUrl(template.baseUrl)
      setTemplateId(template.id)
      setProtocol(template.protocol)
      setSavedModels(clonedModels)
      setTextModel(template.defaultTextModel)
      setVisionModel(template.defaultVisionModel)
      setAudioModel(template.defaultAudioModel)
    } else {
      setName('')
      setApiKey('')
      setBaseUrl('')
      setTemplateId(undefined)
      setProtocol('standardChat')
      setSavedModels([])
      setTextModel('')
      setVisionModel('')
      setAudioModel('')
    }

    setDiscoveryOpen(false)
    setManualOpen(false)
    setManualId('')
    setManualText(true)
    setManualVision(false)
    setManualSpeech(false)
    setManualThinking(false)
    setManualError(null)
    setLegacyExpanded(false)
    setTestResults({ text: null, vision: null, speech: null })
    setModelTestResults({})
    setRunAllStatus('idle')
  }, [open, initial, template])

  // 当前 form 拼出来的 provider snapshot —— 供检索模型 / 测试按钮使用
  const draftProvider = useMemo<AIProvider>(
    () => ({
      ...(initial ?? {}),
      id: initial?.id || 'draft',
      name: name.trim(),
      isBuiltIn,
      apiKey: apiKey.trim(),
      baseUrl: baseUrl.trim(),
      textModel: textModel.trim(),
      visionModel: visionModel.trim(),
      audioModel: audioModel.trim(),
      ...(templateId ? { templateId } : {}),
      protocol,
      savedModels,
      createdAt: initial?.createdAt,
    }),
    [initial, name, apiKey, baseUrl, textModel, visionModel, audioModel, isBuiltIn, templateId, protocol, savedModels],
  )

  const unavailable = useMemo(() => isProviderUnavailable(draftProvider), [draftProvider])

  // 凭证变化 → 清空所有测试结果
  useEffect(() => {
    setTestResults({ text: null, vision: null, speech: null })
    setModelTestResults({})
  }, [apiKey, baseUrl])

  // legacy 主模型文本变化 → 清空 legacy 测试结果
  useEffect(() => {
    setTestResults({ text: null, vision: null, speech: null })
  }, [textModel, visionModel, audioModel])

  const applySavedModels = (nextModels: AIModelEntry[]) => {
    setSavedModels(nextModels)
    const synced = syncLegacyModelsFromSaved(
      { textModel, visionModel, audioModel },
      nextModels,
    )
    setTextModel(synced.textModel ?? '')
    setVisionModel(synced.visionModel ?? '')
    setAudioModel(synced.audioModel ?? '')
  }

  const handleRemoveSavedModel = (modelId: string) => {
    const nextModels = savedModels.filter((m) => m.id !== modelId)
    applySavedModels(nextModels)
    setModelTestResults((prev) => {
      if (!(modelId in prev)) return prev
      const copy = { ...prev }
      delete copy[modelId]
      return copy
    })
  }

  const handleAddManualModel = () => {
    const id = manualId.trim()
    if (!id) return
    if (!isModelAllowed(id)) {
      setManualError(t('ai.editor.providers.savedModels.disallowedError') as string)
      return
    }
    if (savedModels.some((m) => m.id === id)) {
      setManualError(t('ai.editor.providers.savedModels.duplicateError') as string)
      return
    }
    const caps: AIModelCapability[] = []
    if (manualText) caps.push('text', 'chatTools')
    if (manualVision) caps.push('vision')
    if (manualSpeech) caps.push('speech')
    if (caps.length === 0) caps.push('text', 'chatTools')
    if (manualThinking) caps.push('thinking')

    const inferred = inferThinkingControl(draftProvider, id)
    const entry: AIModelEntry = {
      id,
      displayName: id,
      capabilities: caps,
      thinkingControl: manualThinking
        ? inferred.control === 'fixedOn'
          ? 'fixedOn'
          : 'toggle'
        : inferred.control !== 'unsupported'
          ? inferred.control
          : 'unsupported',
    }
    applySavedModels([...savedModels, entry])
    setManualId('')
    setManualError(null)
  }

  const canSave =
    name.trim().length > 0 && apiKey.trim().length > 0 && baseUrl.trim().length > 0

  const handleSave = async () => {
    if (!canSave || saving) return
    const id =
      initial?.id ||
      (typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `prov_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`)

    const next: AIProvider = {
      ...(initial ?? {}),
      id,
      name: name.trim(),
      isBuiltIn,
      apiKey: apiKey.trim(),
      baseUrl: baseUrl.trim(),
      textModel: textModel.trim(),
      visionModel: visionModel.trim(),
      audioModel: audioModel.trim(),
      protocol,
      createdAt: initial?.createdAt || new Date().toISOString(),
    }
    if (templateId !== undefined) {
      next.templateId = templateId
    }
    if (savedModels.length > 0) {
      next.savedModels = savedModels
    } else if ('savedModels' in next) {
      next.savedModels = []
    }
    await onSave(next)
  }

  const runAll = async () => {
    if (unavailable) return
    setRunAllStatus('running')
    setTestResults({ text: null, vision: null, speech: null })
    const capabilities: Array<'text' | 'vision' | 'speech'> = []
    if (textModel.trim()) capabilities.push('text')
    if (visionModel.trim()) capabilities.push('vision')
    if (audioModel.trim()) capabilities.push('speech')
    if (capabilities.length === 0) {
      setRunAllStatus('idle')
      return
    }
    for (const cap of capabilities) {
      try {
        const raw = await testProvider(token, { provider: draftProvider, capability: cap })
        const r: TestProviderResult = {
          ...raw,
          error_message: raw.error_message ? sanitizeDiagnosticError(raw.error_message) : raw.error_message,
        }
        setTestResults((prev) => ({ ...prev, [cap]: r }))
        if (r.success === false && r.error_code === 'AI_TEST_RATE_LIMITED') break
      } catch (err) {
        const errorCode: TestProviderErrorCode =
          err instanceof ApiError && err.status === 429
            ? 'AI_TEST_RATE_LIMITED'
            : err instanceof ApiError && err.code === 'AI_TEST_PROVIDER_UNAVAILABLE'
              ? 'AI_TEST_PROVIDER_UNAVAILABLE'
              : 'AI_TEST_NETWORK'
        const errResult: TestProviderResult = {
          success: false,
          error_code: errorCode,
          error_message: sanitizeDiagnosticError(err instanceof Error ? err.message : String(err)),
          latency_ms: 0,
          preview: '',
        }
        setTestResults((prev) => ({ ...prev, [cap]: errResult }))
        break
      }
    }
    setRunAllStatus('idle')
  }

  const runAllSummary = (() => {
    const tested = (['text', 'vision', 'speech'] as const).filter((c) => testResults[c] !== null)
    if (tested.length === 0) return null
    const passed = tested.filter((c) => testResults[c]?.success).length
    return { tested: tested.length, passed }
  })()

  const hasCredentials = apiKey.trim().length > 0 && baseUrl.trim().length > 0

  return (
    <>
      <Dialog open={open} onOpenChange={(v) => !v && !saving && onClose()}>
        <DialogContent className="flex max-h-[88vh] max-w-lg flex-col gap-0 p-0">
          <DialogHeader className="border-b border-border/60 px-6 py-4">
            <DialogTitle className="text-base">
              {isEdit ? t('ai.editor.providers.edit') : t('ai.editor.providers.add')}
            </DialogTitle>
          </DialogHeader>

          <div className="flex-1 space-y-4 overflow-y-auto px-6 py-5">
            {unavailable ? (
              <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-700 dark:text-amber-300">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{t('ai.editor.providers.unavailableNotice')}</span>
              </div>
            ) : null}

            <div className="space-y-3">
              <Field label={t('ai.editor.providers.field.name')} required>
                <Input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  disabled={saving || isBuiltIn}
                  maxLength={50}
                  placeholder={isBuiltIn ? '智谱GLM' : 'My Provider'}
                />
                {isBuiltIn ? (
                  <p className="mt-1 text-[10px] text-muted-foreground">
                    {t('ai.editor.providers.builtin.locked')}
                  </p>
                ) : null}
              </Field>

              <Field label={t('ai.providers.field.apiKey')} required>
                <Input
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  disabled={saving}
                  placeholder="sk-…"
                  autoComplete="off"
                  spellCheck={false}
                  className="font-mono text-xs"
                />
              </Field>

              <Field label={t('ai.providers.field.baseUrl')} required>
                <Input
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  disabled={saving || initial?.id === BUILTIN_PROVIDER_ID}
                  placeholder="https://api.example.com/v1"
                  className="font-mono text-xs"
                />
              </Field>
            </div>

            {/* 已保存模型列表 */}
            <div className="space-y-2 rounded-lg border border-border/60 bg-muted/10 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-foreground">
                  {t('ai.editor.providers.savedModels.title')} ({savedModels.length})
                </span>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 px-2 text-[11px]"
                    disabled={saving || unavailable || !hasCredentials}
                    onClick={() => setDiscoveryOpen(true)}
                  >
                    <Search className="mr-1 h-3 w-3" />
                    {t('ai.editor.providers.savedModels.discover')}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-[11px]"
                    disabled={saving}
                    onClick={() => {
                      setManualOpen((v) => !v)
                      setManualError(null)
                    }}
                  >
                    <Plus className="mr-1 h-3 w-3" />
                    {t('ai.editor.providers.savedModels.addManual')}
                  </Button>
                </div>
              </div>

              {manualOpen ? (
                <div className="space-y-2 rounded-md border border-border/60 bg-card p-2.5">
                  <div className="flex items-center gap-1.5">
                    <Input
                      value={manualId}
                      onChange={(e) => {
                        setManualId(e.target.value)
                        if (manualError) setManualError(null)
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          handleAddManualModel()
                        }
                      }}
                      placeholder={t('ai.editor.providers.savedModels.manualPlaceholder') as string}
                      className="h-8 flex-1 font-mono text-xs"
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-8 text-xs"
                      disabled={!manualId.trim()}
                      onClick={handleAddManualModel}
                    >
                      {t('ai.editor.providers.savedModels.add')}
                    </Button>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
                    <label className="inline-flex cursor-pointer items-center gap-1">
                      <input
                        type="checkbox"
                        checked={manualText}
                        onChange={(e) => setManualText(e.target.checked)}
                        className="h-3.5 w-3.5 accent-primary"
                      />
                      {t('ai.editor.providers.cap.text')}
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-1">
                      <input
                        type="checkbox"
                        checked={manualVision}
                        onChange={(e) => setManualVision(e.target.checked)}
                        className="h-3.5 w-3.5 accent-primary"
                      />
                      {t('ai.editor.providers.cap.vision')}
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-1">
                      <input
                        type="checkbox"
                        checked={manualSpeech}
                        onChange={(e) => setManualSpeech(e.target.checked)}
                        className="h-3.5 w-3.5 accent-primary"
                      />
                      {t('ai.editor.providers.cap.speech')}
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-1">
                      <input
                        type="checkbox"
                        checked={manualThinking}
                        onChange={(e) => setManualThinking(e.target.checked)}
                        className="h-3.5 w-3.5 accent-primary"
                      />
                      {t('ai.editor.providers.cap.thinking')}
                    </label>
                  </div>
                  {manualError ? (
                    <p className="text-[11px] text-destructive">{manualError}</p>
                  ) : null}
                </div>
              ) : null}

              {savedModels.length === 0 ? (
                <p className="rounded-md border border-dashed border-border/60 px-3 py-4 text-center text-[11px] text-muted-foreground">
                  {t('ai.editor.providers.savedModels.empty')}
                </p>
              ) : (
                <div className="max-h-[200px] space-y-1.5 overflow-y-auto pr-0.5">
                  {savedModels.map((model) => {
                    const thinkingInfo = inferThinkingControl(draftProvider, model.id)
                    const hasThinking =
                      Boolean(model.capabilities?.includes('thinking')) ||
                      thinkingInfo.control === 'toggle' ||
                      thinkingInfo.control === 'effortLevels' ||
                      thinkingInfo.control === 'fixedOn'
                    const testRes = modelTestResults[model.id]
                    const testFailed = Boolean(testRes && !testRes.success)

                    return (
                      <div
                        key={model.id}
                        className="rounded-md border border-border/50 bg-card px-2.5 py-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1">
                              <span className="truncate text-xs font-medium text-foreground">
                                {model.displayName || model.id}
                              </span>
                              {modelSupportsScene(model, 'text') ? (
                                <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                  {t('ai.editor.providers.cap.text')}
                                </span>
                              ) : null}
                              {modelSupportsScene(model, 'vision') ? (
                                <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                  {t('ai.editor.providers.cap.vision')}
                                </span>
                              ) : null}
                              {modelSupportsScene(model, 'speech') ? (
                                <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                  {t('ai.editor.providers.cap.speech')}
                                </span>
                              ) : null}
                              {hasThinking ? (
                                <span className="inline-flex items-center gap-0.5 rounded bg-primary/15 px-1.5 py-0.5 text-[10px] text-primary">
                                  <Sparkles className="h-2.5 w-2.5" />
                                  {thinkingInfo.control === 'fixedOn'
                                    ? t('ai.editor.providers.cap.thinkingFixed')
                                    : t('ai.editor.providers.cap.thinking')}
                                </span>
                              ) : null}
                            </div>
                            {model.displayName && model.displayName !== model.id ? (
                              <p className="truncate font-mono text-[10px] text-muted-foreground">
                                {model.id}
                              </p>
                            ) : null}
                          </div>

                          <div className="flex shrink-0 items-center gap-1">
                            <ProviderTestButton
                              provider={draftProvider}
                              capability={primaryCapabilityForModel(model)}
                              model={model.id}
                              disabled={saving || unavailable || !hasCredentials}
                              externalResult={testRes ?? undefined}
                              onResult={(_cap, res) =>
                                setModelTestResults((prev) => ({ ...prev, [model.id]: res }))
                              }
                            />
                            <Button
                              type="button"
                              size="icon"
                              variant="ghost"
                              className="h-7 w-7 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                              disabled={saving}
                              onClick={() => handleRemoveSavedModel(model.id)}
                              aria-label={t('ai.editor.providers.savedModels.remove') as string}
                              title={t('ai.editor.providers.savedModels.remove') as string}
                            >
                              <X className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </div>

                        {testFailed ? (
                          <p className="mt-1 break-words text-[11px] text-destructive">
                            {formatTestErrorMessage(t, testRes)}
                          </p>
                        ) : null}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            {/* 可折叠:兼容主模型字段(旧版 App 回退) + 一键测试 */}
            <div className="rounded-lg border border-border/60 bg-muted/10">
              <button
                type="button"
                onClick={() => setLegacyExpanded((v) => !v)}
                className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium text-muted-foreground hover:text-foreground"
              >
                <span className="flex items-center gap-1.5">
                  {legacyExpanded ? (
                    <ChevronDown className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" />
                  )}
                  {t('ai.editor.providers.legacySection.title')}
                </span>
                <span className="max-w-[180px] truncate font-mono text-[10px] opacity-80">
                  {[textModel, visionModel, audioModel].filter(Boolean).join(' · ') || '—'}
                </span>
              </button>

              {legacyExpanded ? (
                <div className="space-y-3 border-t border-border/50 px-3 py-3">
                  <ModelFieldWithTest
                    label={t('ai.providers.field.textModel')}
                    value={textModel}
                    onChange={setTextModel}
                    disabled={saving}
                    testDisabled={unavailable || !hasCredentials}
                    provider={draftProvider}
                    capability="text"
                    externalResult={testResults.text}
                    externalStatus={resolveStatus(
                      testResults.text,
                      runAllStatus === 'running' && !!textModel.trim() && testResults.text === null,
                    )}
                    onResult={(cap, r) =>
                      setTestResults((prev) => ({ ...prev, [cap as 'text' | 'vision' | 'speech']: r }))
                    }
                  />
                  <ModelFieldWithTest
                    label={t('ai.providers.field.visionModel')}
                    value={visionModel}
                    onChange={setVisionModel}
                    disabled={saving}
                    testDisabled={unavailable || !hasCredentials}
                    provider={draftProvider}
                    capability="vision"
                    externalResult={testResults.vision}
                    externalStatus={resolveStatus(
                      testResults.vision,
                      runAllStatus === 'running' && !!visionModel.trim() && testResults.vision === null,
                    )}
                    onResult={(cap, r) =>
                      setTestResults((prev) => ({ ...prev, [cap as 'text' | 'vision' | 'speech']: r }))
                    }
                  />
                  <ModelFieldWithTest
                    label={t('ai.providers.field.audioModel')}
                    value={audioModel}
                    onChange={setAudioModel}
                    disabled={saving}
                    testDisabled={unavailable || !hasCredentials}
                    provider={draftProvider}
                    capability="speech"
                    externalResult={testResults.speech}
                    externalStatus={resolveStatus(
                      testResults.speech,
                      runAllStatus === 'running' && !!audioModel.trim() && testResults.speech === null,
                    )}
                    onResult={(cap, r) =>
                      setTestResults((prev) => ({ ...prev, [cap as 'text' | 'vision' | 'speech']: r }))
                    }
                  />

                  <div className="flex items-center justify-between rounded-md border border-border/60 bg-muted/20 px-3 py-2">
                    <span className="text-[11px] text-muted-foreground">
                      {runAllSummary
                        ? t('ai.editor.test.runAllSummary', {
                            passed: runAllSummary.passed,
                            total: runAllSummary.tested,
                          })
                        : t('ai.editor.test.runAllHint')}
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 text-[11px]"
                      onClick={() => void runAll()}
                      disabled={
                        saving ||
                        unavailable ||
                        !hasCredentials ||
                        runAllStatus === 'running' ||
                        (!textModel.trim() && !visionModel.trim() && !audioModel.trim())
                      }
                    >
                      {runAllStatus === 'running' ? (
                        <>
                          <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                          {t('ai.editor.test.running')}
                        </>
                      ) : (
                        t('ai.editor.test.runAll')
                      )}
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          </div>

          <DialogFooter className="border-t border-border/60 bg-muted/20 px-6 py-3">
            <Button variant="outline" size="sm" onClick={onClose} disabled={saving}>
              {t('common.cancel')}
            </Button>
            <Button size="sm" onClick={() => void handleSave()} disabled={!canSave || saving}>
              {saving ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : null}
              {t('common.save')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ModelDiscoveryDialog
        open={discoveryOpen}
        provider={draftProvider}
        selectedModels={savedModels}
        onClose={() => setDiscoveryOpen(false)}
        onApply={applySavedModels}
      />
    </>
  )
}

function Field({
  label,
  required,
  children,
}: {
  label: string
  required?: boolean
  children: React.ReactNode
}) {
  return (
    <div className="space-y-1">
      <Label className="text-[11px]">
        {label}
        {required ? <span className="ml-0.5 text-destructive">*</span> : null}
      </Label>
      {children}
    </div>
  )
}

function ModelFieldWithTest({
  label,
  value,
  onChange,
  disabled,
  testDisabled,
  provider,
  capability,
  externalStatus,
  externalResult,
  onResult,
}: {
  label: string
  value: string
  onChange: (next: string) => void
  disabled?: boolean
  testDisabled?: boolean
  provider: AIProvider
  capability: TestProviderCapability
  externalStatus?: 'idle' | 'running' | 'success' | 'fail'
  externalResult?: TestProviderResult | null
  onResult: (cap: TestProviderCapability, result: TestProviderResult) => void
}) {
  const t = useT()
  const failed = externalResult !== null && externalResult !== undefined && !externalResult.success
  const errorLine = failed ? formatTestErrorMessage(t, externalResult) : ''
  return (
    <div className="space-y-1">
      <Label className="text-[11px]">{label}</Label>
      <div className="flex items-center gap-2">
        <Input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          disabled={disabled}
          className="flex-1 font-mono text-xs"
          placeholder="(optional)"
        />
        <ProviderTestButton
          provider={provider}
          capability={capability}
          disabled={testDisabled || !value.trim()}
          externalStatus={externalStatus}
          externalResult={externalResult}
          onResult={onResult}
        />
      </div>
      {failed ? <p className="break-words text-[11px] text-destructive">{errorLine}</p> : null}
    </div>
  )
}

function resolveStatus(
  result: TestProviderResult | null,
  isRunningExternal: boolean,
): 'idle' | 'running' | 'success' | 'fail' | undefined {
  if (isRunningExternal) return 'running'
  if (result === null) return undefined
  return result.success ? 'success' : 'fail'
}
