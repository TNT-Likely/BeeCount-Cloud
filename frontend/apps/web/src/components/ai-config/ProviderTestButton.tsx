import { useState } from 'react'
import { AlertCircle, CheckCircle2, Loader2, Play } from 'lucide-react'

import { Button, useT } from '@beecount/ui'
import {
  ApiError,
  type AIProvider,
  type TestProviderCapability,
  type TestProviderErrorCode,
  type TestProviderResult,
  testProvider,
} from '@beecount/api-client'

import { useAuth } from '../../context/AuthContext'
import { useWebConfig } from '../../context/WebConfigContext'
import { sanitizeDiagnosticError } from '../../lib/aiProviderTemplates'

type Status = 'idle' | 'running' | 'success' | 'fail'

export type ProviderTestResultSummary = TestProviderResult

interface Props {
  provider: AIProvider
  capability: TestProviderCapability
  /** 显式指定要测试的模型 ID(用于多模型行内测试)。 */
  model?: string
  /** 父组件想感知结果(用于一键测试聚合 / 错误显示)时透传。 */
  onResult?: (capability: TestProviderCapability, result: TestProviderResult) => void
  /** 没配置对应 model 或服务商不可用 → 按钮变 disabled 加 dash 提示。 */
  disabled?: boolean
  /** 批量测试进行中时锁定按钮交互但保留状态展示。 */
  busy?: boolean
  /** 一键测试场景下父级控制 status,组件外部驱动。不传则自管。 */
  externalStatus?: Status
  externalResult?: TestProviderResult | null
}

export function formatTestErrorMessage(
  t: ReturnType<typeof useT>,
  result: TestProviderResult | null | undefined,
  domesticOnly = false,
): string {
  if (!result) return ''
  const code = result.error_code as TestProviderErrorCode | null | undefined
  let localized = ''
  if (code) {
    const key = `ai.editor.test.error.${code}`
    const v = t(key)
    if (v !== key) localized = v as string
  }
  const detail = sanitizeDiagnosticError(result.error_message, domesticOnly)
  if (localized && detail) {
    return `${localized} — ${detail.slice(0, 200)}`
  }
  return localized || detail.slice(0, 200) || (t('ai.editor.test.error.AI_TEST_UNKNOWN') as string)
}

/**
 * 单能力 / 单模型测试按钮 —— loading / ✓ 通过 / ✗ 失败 三态。
 */
export function ProviderTestButton({
  provider,
  capability,
  model,
  onResult,
  disabled = false,
  busy = false,
  externalStatus,
  externalResult,
}: Props) {
  const t = useT()
  const { token } = useAuth()
  const { aiDomesticOnly } = useWebConfig()
  const [internalStatus, setInternalStatus] = useState<Status>('idle')
  const [internalResult, setInternalResult] = useState<TestProviderResult | null>(null)

  const status: Status =
    internalStatus === 'running' ? 'running' : (externalStatus ?? internalStatus)
  const result =
    internalStatus === 'running'
      ? null
      : externalResult !== undefined
        ? externalResult
        : internalResult

  const run = async () => {
    setInternalStatus('running')
    setInternalResult(null)
    try {
      const raw = await testProvider(token, { provider, capability, model })
      const sanitized: TestProviderResult = {
        ...raw,
        error_message: raw.error_message
          ? sanitizeDiagnosticError(raw.error_message, aiDomesticOnly)
          : raw.error_message,
      }
      setInternalResult(sanitized)
      setInternalStatus(sanitized.success ? 'success' : 'fail')
      onResult?.(capability, sanitized)
    } catch (err) {
      const errorCode: TestProviderErrorCode =
        err instanceof ApiError && err.status === 429
          ? 'AI_TEST_RATE_LIMITED'
          : err instanceof ApiError && err.code === 'AI_TEST_PROVIDER_UNAVAILABLE'
            ? 'AI_TEST_PROVIDER_UNAVAILABLE'
            : 'AI_TEST_NETWORK'
      const fallback: TestProviderResult = {
        success: false,
        error_code: errorCode,
        error_message: sanitizeDiagnosticError(
          err instanceof Error ? err.message : String(err),
          aiDomesticOnly,
        ),
        latency_ms: 0,
        preview: '',
      }
      setInternalResult(fallback)
      setInternalStatus('fail')
      onResult?.(capability, fallback)
    }
  }

  if (disabled) {
    return (
      <span
        className="inline-flex h-7 items-center gap-1 rounded-md border border-dashed border-border/60 px-2 text-[11px] text-muted-foreground"
        title={t('ai.editor.test.disabled.noModel') as string}
      >
        —
      </span>
    )
  }

  const errorMessage =
    result && !result.success ? formatTestErrorMessage(t, result, aiDomesticOnly) : ''

  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      className={`h-7 gap-1 px-2 text-[11px] ${
        status === 'success'
          ? 'border-emerald-500/40 text-emerald-600 dark:text-emerald-400'
          : ''
      } ${
        status === 'fail'
          ? 'border-destructive/40 text-destructive hover:text-destructive'
          : ''
      }`}
      onClick={() => void run()}
      disabled={status === 'running' || busy}
      title={
        status === 'fail'
          ? errorMessage
          : status === 'success' && result
            ? (t('ai.editor.test.success', { latency: result.latency_ms }) as string)
            : (t('ai.editor.test.run') as string)
      }
    >
      {status === 'running' ? (
        <Loader2 className="h-3 w-3 animate-spin" />
      ) : status === 'success' ? (
        <CheckCircle2 className="h-3 w-3" />
      ) : status === 'fail' ? (
        <AlertCircle className="h-3 w-3" />
      ) : (
        <Play className="h-3 w-3" />
      )}
      {status === 'running'
        ? t('ai.editor.test.running')
        : status === 'success'
          ? t('ai.editor.test.success', { latency: result?.latency_ms ?? 0 })
          : status === 'fail'
            ? t('ai.editor.test.fail')
            : t('ai.editor.test.run')}
    </Button>
  )
}
