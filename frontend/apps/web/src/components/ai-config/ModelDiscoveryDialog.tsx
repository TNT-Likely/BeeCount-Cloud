import { useCallback, useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Loader2, Plus, RefreshCw, Search, Sparkles } from 'lucide-react'

import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  useT,
} from '@beecount/ui'
import {
  ApiError,
  discoverProviderModels,
  type AIModelCapability,
  type AIModelEntry,
  type AIProvider,
  type DiscoverModelsErrorCode,
  type TestProviderResult,
} from '@beecount/api-client'

import { useAuth } from '../../context/AuthContext'
import { useWebConfig } from '../../context/WebConfigContext'
import {
  inferThinkingControl,
  isModelAllowed,
  isProviderUnavailable,
  mergeDiscoveredModelMetadata,
  modelSupportsScene,
  normalizeBaseUrl,
  primaryCapabilityForModel,
  resolveProviderTemplate,
  sanitizeDiagnosticError,
} from '../../lib/aiProviderTemplates'

import { formatTestErrorMessage, ProviderTestButton } from './ProviderTestButton'

export const MODEL_CATALOG_CACHE_KEY = 'beecount_ai_model_catalog_cache_v1'

type FilterKind = 'all' | 'text' | 'vision' | 'speech' | 'thinking'

type CachedCatalogEntry = {
  updatedAt: string
  models: AIModelEntry[]
  listSupported?: boolean
}

function cacheKeyFor(provider: AIProvider): string {
  return `${provider.id}:${normalizeBaseUrl(provider.baseUrl)}`
}

function readCatalogCache(key: string, domesticOnly: boolean): CachedCatalogEntry | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null
    const raw = window.localStorage.getItem(MODEL_CATALOG_CACHE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Record<string, CachedCatalogEntry>
    const entry = parsed?.[key]
    if (!entry || !Array.isArray(entry.models)) return null
    return {
      updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : '',
      listSupported: entry.listSupported,
      models: entry.models.filter(
        (m) => m && m.id && isModelAllowed(m.id, m.displayName, domesticOnly),
      ),
    }
  } catch {
    return null
  }
}

function writeCatalogCache(key: string, entry: CachedCatalogEntry): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return
    const raw = window.localStorage.getItem(MODEL_CATALOG_CACHE_KEY)
    const store: Record<string, CachedCatalogEntry> = raw ? (JSON.parse(raw) as Record<string, CachedCatalogEntry>) : {}
    store[key] = entry
    window.localStorage.setItem(MODEL_CATALOG_CACHE_KEY, JSON.stringify(store))
  } catch {
    // 忽略本地存储配额/隐私模式异常
  }
}

interface Props {
  open: boolean
  provider: AIProvider
  selectedModels: AIModelEntry[]
  onClose: () => void
  onApply: (models: AIModelEntry[]) => void
}

export function ModelDiscoveryDialog({
  open,
  provider,
  selectedModels,
  onClose,
  onApply,
}: Props) {
  const t = useT()
  const { token } = useAuth()
  const { aiDomesticOnly } = useWebConfig()

  const template = useMemo(() => resolveProviderTemplate(provider), [provider])
  const unavailable = useMemo(
    () => isProviderUnavailable(provider, aiDomesticOnly),
    [provider, aiDomesticOnly],
  )
  const hasCredentials = Boolean(provider.apiKey?.trim() && provider.baseUrl?.trim())
  const cacheKey = useMemo(() => cacheKeyFor(provider), [provider])

  const [discovered, setDiscovered] = useState<AIModelEntry[]>([])
  const [updatedAt, setUpdatedAt] = useState<string | null>(null)
  const [listSupported, setListSupported] = useState(true)
  const [loading, setLoading] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)

  const [checkedMap, setCheckedMap] = useState<Map<string, AIModelEntry>>(new Map())
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<FilterKind>('all')
  const [testResults, setTestResults] = useState<Record<string, TestProviderResult>>({})

  // 手动添加表单
  const [manualId, setManualId] = useState('')
  const [manualText, setManualText] = useState(true)
  const [manualVision, setManualVision] = useState(false)
  const [manualSpeech, setManualSpeech] = useState(false)
  const [manualThinking, setManualThinking] = useState(false)
  const [manualError, setManualError] = useState<string | null>(null)

  const formatDiscoverError = useCallback(
    (code: DiscoverModelsErrorCode | null | undefined, message?: string | null) => {
      let localized = ''
      if (code) {
        const key = `ai.editor.discover.error.${code}`
        const v = t(key)
        if (v !== key) localized = v as string
      }
      const detail = sanitizeDiagnosticError(message, aiDomesticOnly)
      if (localized && detail) return `${localized} — ${detail.slice(0, 180)}`
      return localized || detail.slice(0, 180) || (t('ai.editor.discover.error.AI_DISCOVER_UNKNOWN') as string)
    },
    [t, aiDomesticOnly],
  )

  const fetchModels = useCallback(async () => {
    if (unavailable) {
      setErrorText(formatDiscoverError('AI_DISCOVER_PROVIDER_UNAVAILABLE'))
      return
    }
    if (!hasCredentials) {
      setErrorText(formatDiscoverError('AI_DISCOVER_MISSING_FIELDS'))
      return
    }
    setLoading(true)
    setErrorText(null)
    try {
      const res = await discoverProviderModels(token, {
        baseUrl: normalizeBaseUrl(provider.baseUrl),
        apiKey: (provider.apiKey ?? '').trim(),
        templateId: provider.templateId ?? template?.id ?? null,
        protocol: provider.protocol,
        providerId: provider.id,
      })
      setListSupported(res.list_supported !== false)
      if (!res.success) {
        setErrorText(formatDiscoverError(res.error_code, res.error_message))
        return
      }
      const allowed = (res.models ?? []).filter(
        (m) => m && m.id && isModelAllowed(m.id, m.displayName, aiDomesticOnly),
      )
      const nowIso = new Date().toISOString()
      setDiscovered(allowed)
      setCheckedMap((prev) => {
        let changed = false
        const next = new Map(prev)
        for (const remote of allowed) {
          const existing = next.get(remote.id)
          if (existing) {
            next.set(remote.id, mergeDiscoveredModelMetadata(existing, remote))
            changed = true
          }
        }
        return changed ? next : prev
      })
      setUpdatedAt(nowIso)
      writeCatalogCache(cacheKey, {
        updatedAt: nowIso,
        models: allowed,
        listSupported: res.list_supported !== false,
      })
    } catch (err) {
      const code: DiscoverModelsErrorCode =
        err instanceof ApiError && err.status === 429
          ? 'AI_DISCOVER_RATE_LIMITED'
          : err instanceof ApiError && err.code === 'AI_DISCOVER_PROVIDER_UNAVAILABLE'
            ? 'AI_DISCOVER_PROVIDER_UNAVAILABLE'
            : 'AI_DISCOVER_NETWORK'
      setErrorText(formatDiscoverError(code, err instanceof Error ? err.message : String(err)))
    } finally {
      setLoading(false)
    }
  }, [unavailable, hasCredentials, token, provider, template, cacheKey, formatDiscoverError, aiDomesticOnly])

  // 打开弹窗时初始化已选、读取缓存;无缓存则自动拉取一次
  useEffect(() => {
    if (!open) return
    const nextChecked = new Map<string, AIModelEntry>()
    for (const m of selectedModels) {
      if (m.id && isModelAllowed(m.id, m.displayName, aiDomesticOnly)) {
        nextChecked.set(m.id, m)
      }
    }
    setCheckedMap(nextChecked)
    setSearch('')
    setFilter('all')
    setErrorText(null)
    setTestResults({})
    setManualId('')
    setManualText(true)
    setManualVision(false)
    setManualSpeech(false)
    setManualThinking(false)
    setManualError(null)

    const cached = readCatalogCache(cacheKey, aiDomesticOnly)
    if (cached) {
      for (const remote of cached.models) {
        const existing = nextChecked.get(remote.id)
        if (existing) {
          nextChecked.set(remote.id, mergeDiscoveredModelMetadata(existing, remote))
        }
      }
      setCheckedMap(new Map(nextChecked))
      setDiscovered(cached.models)
      setUpdatedAt(cached.updatedAt || null)
      setListSupported(cached.listSupported !== false)
    } else {
      setDiscovered([])
      setUpdatedAt(null)
      setListSupported(true)
      if (hasCredentials && !unavailable) {
        void fetchModels()
      }
    }
  }, [open, cacheKey]) // eslint-disable-line react-hooks/exhaustive-deps

  // 合并远端检索列表 + 当前已选(含手动添加的)模型
  const combinedModels = useMemo(() => {
    const map = new Map<string, AIModelEntry>()
    for (const m of discovered) {
      if (m.id && isModelAllowed(m.id, m.displayName, aiDomesticOnly)) {
        map.set(m.id, m)
      }
    }
    for (const [id, m] of checkedMap.entries()) {
      if (!map.has(id)) {
        map.set(id, m)
      }
    }
    return Array.from(map.values())
  }, [discovered, checkedMap, aiDomesticOnly])

  const filteredModels = useMemo(() => {
    const q = search.trim().toLowerCase()
    return combinedModels.filter((m) => {
      if (q) {
        const matchId = m.id.toLowerCase().includes(q)
        const matchName = (m.displayName ?? '').toLowerCase().includes(q)
        if (!matchId && !matchName) return false
      }
      if (filter === 'all') return true
      if (filter === 'text') return modelSupportsScene(m, 'text')
      if (filter === 'vision') return modelSupportsScene(m, 'vision')
      if (filter === 'speech') return modelSupportsScene(m, 'speech')
      if (filter === 'thinking') {
        const thinkingInfo =
          m.thinkingControl && m.thinkingControl !== 'unknown'
            ? { control: m.thinkingControl, efforts: m.supportedEfforts ?? [] }
            : inferThinkingControl(provider, m.id)
        return (
          Boolean(m.capabilities?.includes('thinking')) ||
          thinkingInfo.control === 'toggle' ||
          thinkingInfo.control === 'effortLevels' ||
          thinkingInfo.control === 'fixedOn'
        )
      }
      return true
    })
  }, [combinedModels, search, filter, provider])

  const toggleModel = (entry: AIModelEntry) => {
    setCheckedMap((prev) => {
      const next = new Map(prev)
      if (next.has(entry.id)) {
        next.delete(entry.id)
      } else {
        next.set(entry.id, entry)
      }
      return next
    })
  }

  const handleManualAdd = () => {
    const id = manualId.trim()
    if (!id) return
    if (!isModelAllowed(id, undefined, aiDomesticOnly)) {
      setManualError(t('ai.editor.providers.savedModels.disallowedError') as string)
      return
    }
    const caps: AIModelCapability[] = []
    if (manualText) {
      caps.push('text', 'chatTools')
    }
    if (manualVision) caps.push('vision')
    if (manualSpeech) caps.push('speech')
    if (caps.length === 0) caps.push('text', 'chatTools')
    if (manualThinking) caps.push('thinking')

    const inferred = inferThinkingControl(provider, id)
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
    setCheckedMap((prev) => {
      const next = new Map(prev)
      next.set(id, entry)
      return next
    })
    setManualId('')
    setManualError(null)
  }

  const handleApply = () => {
    onApply(Array.from(checkedMap.values()))
    onClose()
  }

  const formattedCacheTime = useMemo(() => {
    if (!updatedAt) return ''
    const d = new Date(updatedAt)
    if (Number.isNaN(d.getTime())) return ''
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  }, [updatedAt])

  const filterPills: { id: FilterKind; label: string }[] = [
    { id: 'all', label: t('ai.editor.discover.filter.all') as string },
    { id: 'text', label: t('ai.editor.providers.cap.text') as string },
    { id: 'vision', label: t('ai.editor.providers.cap.vision') as string },
    { id: 'speech', label: t('ai.editor.providers.cap.speech') as string },
    { id: 'thinking', label: t('ai.editor.providers.cap.thinking') as string },
  ]

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="flex max-h-[88vh] max-w-2xl flex-col gap-0 p-0">
        <DialogHeader className="flex-row items-center justify-between gap-2 border-b border-border/60 px-6 py-4 pr-12">
          <div>
            <DialogTitle className="text-base">{t('ai.editor.discover.title')}</DialogTitle>
            {formattedCacheTime ? (
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                {t('ai.editor.discover.cachedAt', { time: formattedCacheTime })}
              </p>
            ) : null}
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8 text-xs"
            disabled={loading || unavailable || !hasCredentials}
            onClick={() => void fetchModels()}
          >
            {loading ? (
              <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
            )}
            {loading ? t('ai.editor.discover.refreshing') : t('ai.editor.discover.refresh')}
          </Button>
        </DialogHeader>

        <div className="space-y-3 overflow-y-auto px-6 py-4">
          {/* 搜索 + 能力过滤 */}
          <div className="space-y-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t('ai.editor.discover.searchPlaceholder') as string}
                className="h-8 pl-8 text-xs"
              />
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {filterPills.map((pill) => (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setFilter(pill.id)}
                  className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition ${
                    filter === pill.id
                      ? 'border-primary bg-primary/15 text-primary'
                      : 'border-border/60 bg-muted/20 text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {pill.label}
                </button>
              ))}
            </div>
          </div>

          {/* 接入点提示(如火山方舟) */}
          {(!listSupported || template?.discoveryStyle === 'endpointIdOrModels') && !errorText ? (
            <div className="rounded-md border border-border/60 bg-muted/20 px-3 py-2 text-[11px] text-muted-foreground">
              {t('ai.editor.discover.endpointTip')}
            </div>
          ) : null}

          {/* 优雅错误条(保留已有缓存列表) */}
          {errorText ? (
            <div className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="break-words">{errorText}</span>
            </div>
          ) : null}

          {/* 模型列表 */}
          <div className="max-h-[260px] space-y-1.5 overflow-y-auto rounded-lg border border-border/50 bg-muted/10 p-2">
            {loading && combinedModels.length === 0 ? (
              <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                {t('ai.editor.discover.refreshing')}
              </div>
            ) : filteredModels.length === 0 ? (
              <p className="py-6 text-center text-xs text-muted-foreground">
                {t('ai.editor.discover.empty')}
              </p>
            ) : (
              filteredModels.map((entry) => {
                const checked = checkedMap.has(entry.id)
                const thinkingInfo =
                  entry.thinkingControl && entry.thinkingControl !== 'unknown'
                    ? { control: entry.thinkingControl, efforts: entry.supportedEfforts ?? [] }
                    : inferThinkingControl(provider, entry.id)
                const hasThinking =
                  Boolean(entry.capabilities?.includes('thinking')) ||
                  thinkingInfo.control === 'toggle' ||
                  thinkingInfo.control === 'effortLevels' ||
                  thinkingInfo.control === 'fixedOn'
                const testRes = testResults[entry.id]
                const testFailed = Boolean(testRes && !testRes.success)

                return (
                  <div
                    key={entry.id}
                    className={`rounded-md border px-3 py-2 transition ${
                      checked
                        ? 'border-primary/40 bg-primary/5'
                        : 'border-border/50 bg-card hover:bg-muted/20'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleModel(entry)}
                          className="mt-1 h-3.5 w-3.5 rounded border-border accent-primary"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-xs font-medium text-foreground">
                              {entry.displayName || entry.id}
                            </span>
                            {modelSupportsScene(entry, 'text') ? (
                              <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                {t('ai.editor.providers.cap.text')}
                              </span>
                            ) : null}
                            {modelSupportsScene(entry, 'vision') ? (
                              <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                {t('ai.editor.providers.cap.vision')}
                              </span>
                            ) : null}
                            {modelSupportsScene(entry, 'speech') ? (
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
                          {entry.displayName && entry.displayName !== entry.id ? (
                            <p className="truncate font-mono text-[10px] text-muted-foreground">
                              {entry.id}
                            </p>
                          ) : null}
                        </div>
                      </label>
                      <div className="shrink-0">
                        <ProviderTestButton
                          provider={provider}
                          capability={primaryCapabilityForModel(entry)}
                          model={entry.id}
                          disabled={unavailable || !hasCredentials}
                          onResult={(_cap, res) =>
                            setTestResults((prev) => ({ ...prev, [entry.id]: res }))
                          }
                        />
                      </div>
                    </div>
                    {testFailed ? (
                      <p className="mt-1 break-words pl-6 text-[11px] text-destructive">
                        {formatTestErrorMessage(t, testRes, aiDomesticOnly)}
                      </p>
                    ) : null}
                  </div>
                )
              })
            )}
          </div>

          {/* 手动添加模型 ID */}
          <div className="space-y-2 rounded-lg border border-border/60 bg-muted/15 p-3">
            <div className="text-xs font-medium text-foreground">
              {t('ai.editor.discover.manualTitle')}
            </div>
            <div className="flex items-center gap-2">
              <Input
                value={manualId}
                onChange={(e) => {
                  setManualId(e.target.value)
                  if (manualError) setManualError(null)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    handleManualAdd()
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
                onClick={handleManualAdd}
              >
                <Plus className="mr-1 h-3.5 w-3.5" />
                {t('ai.editor.providers.savedModels.add')}
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
              <label className="inline-flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={manualText}
                  onChange={(e) => setManualText(e.target.checked)}
                  className="h-3.5 w-3.5 accent-primary"
                />
                {t('ai.editor.providers.cap.text')}
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={manualVision}
                  onChange={(e) => setManualVision(e.target.checked)}
                  className="h-3.5 w-3.5 accent-primary"
                />
                {t('ai.editor.providers.cap.vision')}
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={manualSpeech}
                  onChange={(e) => setManualSpeech(e.target.checked)}
                  className="h-3.5 w-3.5 accent-primary"
                />
                {t('ai.editor.providers.cap.speech')}
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1.5">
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
        </div>

        <DialogFooter className="flex items-center justify-between border-t border-border/60 bg-muted/20 px-6 py-3 sm:justify-between">
          <span className="text-xs text-muted-foreground">
            {t('ai.editor.discover.selectedCount', { count: checkedMap.size })}
          </span>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="button" size="sm" onClick={handleApply}>
              {t('ai.editor.discover.apply', { count: checkedMap.size })}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
