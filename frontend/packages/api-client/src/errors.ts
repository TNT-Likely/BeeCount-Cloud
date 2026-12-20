/** 422 响应里逐项的校验原因(服务端 error_handling.py 的 `validation` 数组)。 */
export type ApiValidationItem = {
  /** pydantic 的 error type;服务端自定义的 type 是与网页约定好的原因标识。 */
  type: string
  /** 出错字段的位置,例如 `['body', 'name']`。 */
  loc: Array<string | number>
  msg: string
  /** 校验上下文,例如 `{ max_length: 20 }`;数字以服务端给的为准。 */
  ctx?: Record<string, unknown>
}

export class ApiError extends Error {
  status: number
  code?: string
  latestChangeId?: number
  latestServerTimestamp?: string | null
  /** server 端附加的调试 raw payload(目前给 AI parse 错误暴露 LLM 原始输出)。 */
  raw?: string
  /** 只在 422(VALIDATION_ERROR)时有值:服务端给出的具体校验原因。 */
  validation?: ApiValidationItem[]

  constructor(
    message: string,
    options: {
      status: number
      code?: string
      latestChangeId?: number
      latestServerTimestamp?: string | null
      raw?: string
      validation?: ApiValidationItem[]
    }
  ) {
    super(message)
    this.name = 'ApiError'
    this.status = options.status
    this.code = options.code
    this.latestChangeId = options.latestChangeId
    this.latestServerTimestamp = options.latestServerTimestamp
    this.raw = options.raw
    this.validation = options.validation
  }
}

function parseValidation(raw: unknown): ApiValidationItem[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const items: ApiValidationItem[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const item = entry as Record<string, unknown>
    if (typeof item.type !== 'string' || typeof item.msg !== 'string') continue
    items.push({
      type: item.type,
      loc: Array.isArray(item.loc) ? item.loc : [],
      msg: item.msg,
      ctx:
        item.ctx && typeof item.ctx === 'object'
          ? (item.ctx as Record<string, unknown>)
          : undefined
    })
  }
  return items.length > 0 ? items : undefined
}

export async function extractApiError(res: Response): Promise<ApiError> {
  const text = await res.text()
  if (!text) {
    return new ApiError(`HTTP ${res.status}`, { status: res.status })
  }

  let message = text
  let code: string | undefined
  let latestChangeId: number | undefined
  let latestServerTimestamp: string | null | undefined
  let raw: string | undefined
  let validation: ApiValidationItem[] | undefined

  try {
    const json = JSON.parse(text) as any
    // server 端 error_handling.py 把 HTTPException 的 detail dict 展开到顶层,
    // 包括我们的 `error_code` / `raw`。优先用顶层的 error_code(更有语义),
    // fallback 到 error.code(generic)
    const maybeCode = json?.error_code || json?.error?.code
    const maybeMessage = json?.error?.message || json?.detail
    const maybeLatestChangeId = json?.latest_change_id
    const maybeLatestServerTimestamp = json?.latest_server_timestamp
    const maybeRaw = json?.raw  // AI parse 失败时 server 附加 LLM 原始输出

    if (typeof maybeCode === 'string' && maybeCode) code = maybeCode
    if (maybeMessage) message = String(maybeMessage)
    if (typeof maybeLatestChangeId === 'number') latestChangeId = maybeLatestChangeId
    if (typeof maybeLatestServerTimestamp === 'string' || maybeLatestServerTimestamp === null) {
      latestServerTimestamp = maybeLatestServerTimestamp
    }
    if (typeof maybeRaw === 'string') raw = maybeRaw
    // 422 的逐项原因:调用方据此说出「哪一项为什么没过」,而不是通用的失败提示。
    validation = parseValidation(json?.validation)
  } catch {
    // keep plain text fallback
  }

  const resolvedMessage = code ? `[${code}] ${message}` : message
  return new ApiError(resolvedMessage, {
    status: res.status,
    code,
    latestChangeId,
    latestServerTimestamp,
    raw,
    validation
  })
}
