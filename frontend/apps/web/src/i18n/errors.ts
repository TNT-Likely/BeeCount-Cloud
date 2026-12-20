import type { TranslateParams } from '@beecount/ui'
import { ApiError, type ApiValidationItem } from '@beecount/api-client'
import { CATEGORY_NAME_MAX_LENGTH } from '@beecount/web-features'


const ERROR_KEYS: Record<string, string> = {
  AUTH_INVALID_CREDENTIALS: 'error.AUTH_INVALID_CREDENTIALS',
  INTERNAL_ERROR: 'error.INTERNAL_ERROR',
  WRITE_CONFLICT: 'error.WRITE_CONFLICT',
  WRITE_ROLE_FORBIDDEN: 'error.WRITE_ROLE_FORBIDDEN',
  SHARE_ROLE_FORBIDDEN: 'error.SHARE_ROLE_FORBIDDEN',
  SYNC_VIEWER_WRITE_FORBIDDEN: 'error.SYNC_VIEWER_WRITE_FORBIDDEN',
  SYNC_LEDGER_WRITE_FORBIDDEN: 'error.SYNC_LEDGER_WRITE_FORBIDDEN',
  AUTH_INSUFFICIENT_SCOPE: 'error.AUTH_INSUFFICIENT_SCOPE',
  ADMIN_FORBIDDEN: 'error.ADMIN_FORBIDDEN',
  RATE_LIMITED: 'error.RATE_LIMITED',
  LEDGER_ALREADY_EXISTS: 'error.LEDGER_ALREADY_EXISTS',
  ENTITY_NOT_FOUND: 'error.ENTITY_NOT_FOUND',
  WRITE_VALIDATION_FAILED: 'error.WRITE_VALIDATION_FAILED',
  // 分类改名超长:服务端返回 400 + 这个专属 code。新建超长是 422,走下面的 VALIDATION_REASONS。
  CATEGORY_NAME_TOO_LONG: 'categories.error.nameTooLong',
  USER_EMAIL_EXISTS: 'error.USER_EMAIL_EXISTS',
  USER_PASSWORD_TOO_SHORT: 'error.USER_PASSWORD_TOO_SHORT',
  SHARE_MEMBER_USER_NOT_FOUND: 'error.SHARE_MEMBER_USER_NOT_FOUND',
  ADMIN_USER_DELETE_SELF_FORBIDDEN: 'error.ADMIN_USER_DELETE_SELF_FORBIDDEN',
  ADMIN_USER_DELETE_LAST_ADMIN_FORBIDDEN: 'error.ADMIN_USER_DELETE_LAST_ADMIN_FORBIDDEN'
}

// 文案里要带参数的 code。分类名上限的数字与表单提示用同一个常量。
const PARAMETERIZED_KEYS: Record<string, (err: ApiError) => TranslateParams> = {
  WRITE_CONFLICT: (err) => ({
    latestChangeId: err.latestChangeId ?? 'unknown',
    latestServerTimestamp: err.latestServerTimestamp ?? 'unknown'
  }),
  CATEGORY_NAME_TOO_LONG: () => ({ max: CATEGORY_NAME_MAX_LENGTH })
}

// 422 里服务端自定义的 validation[].type → 本地化原因。上限数字优先用服务端
// 随错误带回的 ctx(以拒绝这次请求的那一端为准),没有再退回本地常量。
const VALIDATION_REASONS: Record<
  string,
  (item: ApiValidationItem) => { key: string; params: TranslateParams }
> = {
  category_name_too_long: (item) => ({
    key: 'categories.error.nameTooLong',
    params: {
      max: typeof item.ctx?.max_length === 'number' ? item.ctx.max_length : CATEGORY_NAME_MAX_LENGTH
    }
  })
}

type Translator = (key: string, params?: TranslateParams) => string

/**
 * 422:说出服务端给出的具体原因,不再只提示「操作失败,请稍后重试。」。
 * 登记过的原因用本地化文案;没登记的原样带出服务端原话,至少让用户知道是哪一项没过。
 */
function describeValidationError(err: ApiError, t: Translator): string {
  const first = err.validation?.[0]
  // 服务端没带明细:保持原来的通用提示。
  if (!first) return t('error.default')
  const known = VALIDATION_REASONS[first.type]
  if (known) {
    const { key, params } = known(first)
    return t(key, params)
  }
  const field = first.loc.filter((part) => part !== 'body').pop()
  const reason = first.msg.replace(/^Value error, /, '')
  return t('error.VALIDATION_ERROR', { reason: field ? `${field}: ${reason}` : reason })
}

function resolveApiErrorMessage(err: ApiError, t: Translator): string {
  if (!err.code) return err.message
  if (err.validation) return describeValidationError(err, t)
  const key = ERROR_KEYS[err.code]
  if (!key) return t('error.default')
  return t(key, PARAMETERIZED_KEYS[err.code]?.(err))
}

export function localizeError(err: unknown, t: Translator): string {
  if (err instanceof ApiError) {
    return resolveApiErrorMessage(err, t)
  }
  if (err instanceof Error) return err.message
  return t('error.default')
}
