import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  Loader2,
  Play,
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
  type TestProviderErrorCode,
  type TestProviderResult,
  testProvider,
} from '@beecount/api-client'

import { useAuth } from '../../context/AuthContext'
import { useWebConfig } from '../../context/WebConfigContext'
import {
  type AIProviderTemplate,
  getEffectiveSavedModels,
  inferThinkingControl,
  isModelAllowed,
  isProviderUnavailable,
  modelSupportsScene,
  normalizeBaseUrl,
  primaryCapabilityForModel,
  resolveProviderTemplate,
  sanitizeDiagnosticError,
  syncLegacyModelsFromSaved,
} from '../../lib/aiProviderTemplates'

import { ModelDiscoveryDialog } from './ModelDiscoveryDialog'
import { ProviderLogo } from './ProviderLogo'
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
 * 预设服务商模板默认锁定 Base URL 为官方只读地址（与内置智谱 GLM 一致）；
 * 自定义服务商及历史上已配置为非官方地址的存量服务商仍保留可编辑。
 */
export function isPresetBaseUrlLocked(
  initial: AIProvider | null,
  template: AIProviderTemplate | null,
): boolean {
  if (initial?.isBuiltIn === true || initial?.id === BUILTIN_PROVIDER_ID) {
    return true
  }
  const preset = initial ? resolveProviderTemplate(initial) : template
  if (!preset || preset.isCustom || !preset.baseUrl.trim()) {
    return false
  }
  if (!initial) {
    return true
  }
  const existing = normalizeBaseUrl(initial.baseUrl).toLowerCase()
  const official = normalizeBaseUrl(preset.baseUrl).toLowerCase()
  return !existing || existing === official
}

/**
 * 添加 / 编辑服务商 dialog —— 支持模板预填、多模型保存、检索模型、单模型/一键测试
 * 及国内合规拦截提示；旧版 `textModel`/`visionModel`/`audioModel` 字段静默同步保持向后兼容。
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
  const { aiDomesticOnly } = useWebConfig()
  const isEdit = initial !== null
  const isBuiltIn = initial?.isBuiltIn === true

  const [name, setName] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [templateId, setTemplateId] = useState<string | null | undefined>(undefined)
  const [protocol, setProtocol] = useState<AIProviderProtocol>('standardChat')
  const [savedModels, setSavedModels] = useState<AIModelEntry[]>([])

  // 检索模型弹窗 & 快捷手动添加
  const [discoveryOpen, setDiscoveryOpen] = useState(false)
  const [manualOpen, setManualOpen] = useState(false)
  const [manualId, setManualId] = useState('')
  const [manualText, setManualText] = useState(true)
  const [manualVision, setManualVision] = useState(false)
  const [manualSpeech, setManualSpeech] = useState(false)
  const [manualThinking, setManualThinking] = useState(false)
  const [manualError, setManualError] = useState<string | null>(null)

  // 按 modelId 缓存测试结果 + 一键测试状态
  const [modelTestResults, setModelTestResults] = useState<Record<string, TestProviderResult>>({})
  const [runAllStatus, setRunAllStatus] = useState<'idle' | 'running'>('idle')
  const [runAllRunningId, setRunAllRunningId] = useState<string | null>(null)
  const runAllSeqRef = useRef(0)

  // open 切换时重新初始化 form
  useEffect(() => {
    runAllSeqRef.current += 1
    if (!open) {
      setRunAllStatus('idle')
      setRunAllRunningId(null)
      return
    }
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
    } else {
      setName('')
      setApiKey('')
      setBaseUrl('')
      setTemplateId(undefined)
      setProtocol('standardChat')
      setSavedModels([])
    }

    setDiscoveryOpen(false)
    setManualOpen(false)
    setManualId('')
    setManualText(true)
    setManualVision(false)
    setManualSpeech(false)
    setManualThinking(false)
    setManualError(null)
    setModelTestResults({})
    setRunAllStatus('idle')
    setRunAllRunningId(null)
  }, [open, initial, template])

  // 静默维护旧版 textModel / visionModel / audioModel 兼容主模型字段
  const legacySeed = useMemo(
    () =>
      initial ??
      (template
        ? {
            textModel: template.defaultTextModel,
            visionModel: template.defaultVisionModel,
            audioModel: template.defaultAudioModel,
          }
        : {}),
    [initial, template],
  )

  const legacyModels = useMemo(
    () => syncLegacyModelsFromSaved(legacySeed, savedModels),
    [legacySeed, savedModels],
  )

  const isBaseUrlLocked = useMemo(
    () => isPresetBaseUrlLocked(initial, template),
    [initial, template],
  )

  const lockedBaseUrl = useMemo(() => {
    if (!isBaseUrlLocked) return baseUrl.trim()
    if (isBuiltIn || initial?.id === BUILTIN_PROVIDER_ID) {
      return (initial?.baseUrl ?? baseUrl).trim()
    }
    const preset = initial ? resolveProviderTemplate(initial) : template
    return (preset?.baseUrl || baseUrl).trim()
  }, [isBaseUrlLocked, isBuiltIn, initial, template, baseUrl])

  // 当前 form 拼出来的 provider snapshot —— 供检索模型 / 测试按钮使用
  const draftProvider = useMemo<AIProvider>(
    () => ({
      ...(initial ?? {}),
      id: initial?.id || 'draft',
      name: name.trim(),
      isBuiltIn,
      apiKey: apiKey.trim(),
      baseUrl: lockedBaseUrl,
      textModel: legacyModels.textModel ?? '',
      visionModel: legacyModels.visionModel ?? '',
      audioModel: legacyModels.audioModel ?? '',
      ...(templateId ? { templateId } : {}),
      protocol,
      savedModels,
      createdAt: initial?.createdAt,
    }),
    [initial, name, apiKey, lockedBaseUrl, legacyModels, isBuiltIn, templateId, protocol, savedModels],
  )

  const unavailable = useMemo(
    () => isProviderUnavailable(draftProvider, aiDomesticOnly),
    [draftProvider, aiDomesticOnly],
  )

  const resolvedTemplate = useMemo(
    () => template ?? resolveProviderTemplate(draftProvider),
    [template, draftProvider],
  )

  // 凭证变化 → 清空所有测试结果并中止进行中的批量测试
  useEffect(() => {
    runAllSeqRef.current += 1
    setModelTestResults({})
    setRunAllRunningId(null)
    setRunAllStatus('idle')
  }, [apiKey, baseUrl])

  const applySavedModels = (nextModels: AIModelEntry[]) => {
    setSavedModels(nextModels)
    const validIds = new Set(nextModels.map((m) => m.id))
    setModelTestResults((prev) => {
      const next: Record<string, TestProviderResult> = {}
      let changed = false
      for (const [id, res] of Object.entries(prev)) {
        if (validIds.has(id)) {
          next[id] = res
        } else {
          changed = true
        }
      }
      return changed ? next : prev
    })
  }

  const handleRemoveSavedModel = (modelId: string) => {
    const nextModels = savedModels.filter((m) => m.id !== modelId)
    applySavedModels(nextModels)
  }

  const handleAddManualModel = () => {
    const id = manualId.trim()
    if (!id) return
    if (!isModelAllowed(id, undefined, aiDomesticOnly)) {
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
    name.trim().length > 0 && apiKey.trim().length > 0 && lockedBaseUrl.length > 0

  const handleSave = async () => {
    if (!canSave || saving) return
    const id =
      initial?.id ||
      (typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `prov_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`)

    const syncedLegacy = syncLegacyModelsFromSaved(legacySeed, savedModels)
    const next: AIProvider = {
      ...(initial ?? {}),
      id,
      name: name.trim(),
      isBuiltIn,
      apiKey: apiKey.trim(),
      baseUrl: lockedBaseUrl,
      textModel: syncedLegacy.textModel ?? '',
      visionModel: syncedLegacy.visionModel ?? '',
      audioModel: syncedLegacy.audioModel ?? '',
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

  const hasCredentials = apiKey.trim().length > 0 && baseUrl.trim().length > 0

  const runAll = async () => {
    if (unavailable || !hasCredentials || savedModels.length === 0 || runAllStatus === 'running') {
      return
    }
    const runSeq = ++runAllSeqRef.current
    setRunAllStatus('running')
    setRunAllRunningId(null)
    setModelTestResults({})

    const modelsToTest = [...savedModels]
    for (const model of modelsToTest) {
      if (runAllSeqRef.current !== runSeq) return
      setRunAllRunningId(model.id)
      try {
        const raw = await testProvider(token, {
          provider: draftProvider,
          capability: primaryCapabilityForModel(model),
          model: model.id,
        })
        if (runAllSeqRef.current !== runSeq) return
        const r: TestProviderResult = {
          ...raw,
          error_message: raw.error_message
            ? sanitizeDiagnosticError(raw.error_message, aiDomesticOnly)
            : raw.error_message,
        }
        setModelTestResults((prev) => ({ ...prev, [model.id]: r }))
        if (r.success === false && r.error_code === 'AI_TEST_RATE_LIMITED') break
      } catch (err) {
        if (runAllSeqRef.current !== runSeq) return
        const errorCode: TestProviderErrorCode =
          err instanceof ApiError && err.status === 429
            ? 'AI_TEST_RATE_LIMITED'
            : err instanceof ApiError && err.code === 'AI_TEST_PROVIDER_UNAVAILABLE'
              ? 'AI_TEST_PROVIDER_UNAVAILABLE'
              : 'AI_TEST_NETWORK'
        const errResult: TestProviderResult = {
          success: false,
          error_code: errorCode,
          error_message: sanitizeDiagnosticError(
            err instanceof Error ? err.message : String(err),
            aiDomesticOnly,
          ),
          latency_ms: 0,
          preview: '',
        }
        setModelTestResults((prev) => ({ ...prev, [model.id]: errResult }))
        break
      }
    }

    if (runAllSeqRef.current === runSeq) {
      setRunAllRunningId(null)
      setRunAllStatus('idle')
    }
  }

  const runAllSummary = useMemo(() => {
    const testedModels = savedModels.filter((m) => Boolean(modelTestResults[m.id]))
    if (testedModels.length === 0) return null
    const passed = testedModels.filter((m) => modelTestResults[m.id]?.success).length
    return { tested: testedModels.length, passed }
  }, [savedModels, modelTestResults])

  return (
    <>
      <Dialog open={open} onOpenChange={(v) => !v && !saving && onClose()}>
        <DialogContent className="flex max-h-[88vh] max-w-lg flex-col gap-0 p-0">
          <DialogHeader className="border-b border-border/60 px-6 py-4">
            <DialogTitle className="flex items-center gap-2 text-base">
              <ProviderLogo
                template={resolvedTemplate}
                provider={draftProvider}
                unavailable={unavailable}
                size="sm"
              />
              <span>
                {isEdit ? t('ai.editor.providers.edit') : t('ai.editor.providers.add')}
              </span>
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
                  value={lockedBaseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  disabled={saving || isBaseUrlLocked}
                  placeholder="https://api.example.com/v1"
                  className="font-mono text-xs"
                />
              </Field>
            </div>

            {/* 已保存模型列表 */}
            <div className="space-y-2 rounded-lg border border-border/60 bg-muted/10 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-semibold text-foreground">
                    {t('ai.editor.providers.savedModels.title')} ({savedModels.length})
                  </span>
                  {runAllSummary ? (
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                        runAllSummary.passed === runAllSummary.tested
                          ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                          : runAllSummary.passed === 0
                            ? 'bg-destructive/15 text-destructive'
                            : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                      }`}
                    >
                      {t('ai.editor.test.runAllSummary', {
                        passed: runAllSummary.passed,
                        total: runAllSummary.tested,
                      })}
                    </span>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 px-2 text-[11px]"
                    disabled={saving || unavailable || !hasCredentials || runAllStatus === 'running'}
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
                    disabled={saving || runAllStatus === 'running'}
                    onClick={() => {
                      setManualOpen((v) => !v)
                      setManualError(null)
                    }}
                  >
                    <Plus className="mr-1 h-3 w-3" />
                    {t('ai.editor.providers.savedModels.addManual')}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 px-2 text-[11px]"
                    title={t('ai.editor.test.runAllHint') as string}
                    disabled={
                      saving ||
                      unavailable ||
                      !hasCredentials ||
                      savedModels.length === 0 ||
                      runAllStatus === 'running'
                    }
                    onClick={() => void runAll()}
                  >
                    {runAllStatus === 'running' ? (
                      <>
                        <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                        {t('ai.editor.test.running')}
                      </>
                    ) : (
                      <>
                        <Play className="mr-1 h-3 w-3" />
                        {t('ai.editor.test.runAll')}
                      </>
                    )}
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
                <div className="max-h-[280px] space-y-1.5 overflow-y-auto pr-0.5">
                  {savedModels.map((model) => {
                    const {
                      label: visibleModelLabel,
                      subId: visibleModelSubId,
                      disallowed: modelDisallowed,
                    } = resolveSavedModelDisplay(
                      model,
                      t('ai.providers.legacyUnavailableName') as string,
                      aiDomesticOnly,
                    )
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
                                {visibleModelLabel}
                              </span>
                              {modelDisallowed ? (
                                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                                  {t('ai.providers.badge.unavailable')}
                                </span>
                              ) : null}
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
                            {visibleModelSubId ? (
                              <p className="truncate font-mono text-[10px] text-muted-foreground">
                                {visibleModelSubId}
                              </p>
                            ) : null}
                          </div>

                          <div className="flex shrink-0 items-center gap-1">
                            <ProviderTestButton
                              provider={draftProvider}
                              capability={primaryCapabilityForModel(model)}
                              model={model.id}
                              disabled={saving || unavailable || modelDisallowed || !hasCredentials}
                              busy={runAllStatus === 'running'}
                              externalStatus={resolveModelTestStatus(
                                testRes,
                                runAllRunningId === model.id,
                              )}
                              externalResult={testRes ?? null}
                              onResult={(_cap, res) =>
                                setModelTestResults((prev) => ({ ...prev, [model.id]: res }))
                              }
                            />
                            <Button
                              type="button"
                              size="icon"
                              variant="ghost"
                              className="h-7 w-7 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                              disabled={saving || runAllStatus === 'running'}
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
                            {formatTestErrorMessage(t, testRes, aiDomesticOnly)}
                          </p>
                        ) : null}
                      </div>
                    )
                  })}
                </div>
              )}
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

export function resolveSavedModelDisplay(
  model: Pick<AIModelEntry, 'id' | 'displayName'>,
  unavailableLabel: string,
  domesticOnly = false,
): { label: string; subId: string | null; disallowed: boolean } {
  const disallowed = !isModelAllowed(model.id, model.displayName, domesticOnly)
  if (disallowed) {
    return { label: unavailableLabel, subId: null, disallowed: true }
  }
  const label = model.displayName || model.id
  const subId = model.displayName && model.displayName !== model.id ? model.id : null
  return { label, subId, disallowed: false }
}

function resolveModelTestStatus(
  result: TestProviderResult | undefined,
  isRunningExternal: boolean,
): 'idle' | 'running' | 'success' | 'fail' {
  if (isRunningExternal) return 'running'
  if (!result) return 'idle'
  return result.success ? 'success' : 'fail'
}
