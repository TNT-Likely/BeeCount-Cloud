import { authedRequest } from './http'

export type ReconBook = { id: string; name: string; writable: boolean; movement: number }
export type ReconOptions = {
  mode: 'off' | 'balance' | 'draft' | 'full'
  accounts: {
    id: string
    name: string
    suffix?: string
    recent?: { id: string; month: string; draft: boolean } | null
  }[]
  books: ReconBook[]
  categories: { id: string; name: string; kind: string; parent?: string }[]
}
export type ReconSnapshot = {
  opening: number
  closing: number
  books: ReconBook[]
  name: string
  suffix?: string
}
export type ReconLine = {
  source: string
  line: number
  amount: number
  at: string
  label: string
  restricted: boolean
  exact: boolean
  bank_source?: string
}
export type ReconLeg = {
  id: string
  ledger: string
  tx: string
  leg: string
  at: string
  amount: number
  label: string
  category?: string
  tags?: string
}
export type ReconChoice = {
  action: 'link' | 'create' | 'exclude' | 'aux' | 'defer' | 'remove'
  leg?: string
  category?: string
  note?: string
  reason?: string
  category_name?: string
}
export type ReconRecord = {
  id: string
  account: string
  month: string
  zone: string
  version: number
  number: number
  state: 'draft' | 'balance' | 'closed' | 'superseded' | 'reversed'
  closing: number
  book: number
  count: number
  created: number
  stale?: boolean
  updated_at: string
}
type Statement = { rows: ReconLine[]; skipped: { line: number; reason: string }[]; count: number }
export type ReconSession = ReconRecord & {
  snapshot: ReconSnapshot
  opening: number
  target: string
  target_name?: string
  wallet: string
  bank: Statement
  aux: Statement
  choices: Record<string, ReconChoice>
  transactions: Record<string, ReconLeg>
  nearby: {
    at: string
    amount: number
    reason: 'unassigned' | 'adjacent'
    label: string
    book: string
  }[]
  invalidated?: string[]
  blockers: string[]
  before?: number
  delta: number
  links?: Record<string, string>
  books?: ReconBook[]
}
export type ReconColumns = {
  headers: string[]
  mapping: Record<string, string>
  sample: string[]
  count: number
}
export type ReconReview = {
  token: string
  expires: number
  created: number
  linked: number
  delta: number
  difference: number
}
export type ReconSetup = { account: string; month: string; zone: string; closing: string }
export type ReconAction = 'commit' | 'undo'
export type ReconReceipt = { id: string; version: number; action: ReconAction }

export function reconciliationApi(token: string) {
  function send<T>(path: string, method = 'GET', body?: unknown, version?: number, key?: string) {
    const headers: Record<string, string> = {}
    if (version != null) headers['If-Match'] = String(version)
    if (key) headers['Idempotency-Key'] = key
    const multipart = body instanceof FormData
    if (body && !multipart) headers['Content-Type'] = 'application/json'
    return authedRequest<T>(token, '/reconciliations' + path, {
      method,
      headers,
      body: multipart ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(method === 'GET' ? 10000 : 30000),
    })
  }
  const session = (row: ReconRecord) => '/sessions/' + row.id
  return {
    options: () => send<ReconOptions>('/options'),
    history: (account: string) =>
      send<ReconRecord[]>('/history?account_id=' + encodeURIComponent(account)),
    get: (id: string) => send<ReconSession>('/sessions/' + encodeURIComponent(id)),
    columns: (file: File) => {
      const data = new FormData()
      data.set('file', file)
      return send<ReconColumns>('/columns', 'POST', data)
    },
    replacement: (payload: FormData) =>
      send<{ added: number; removed: number; changed: number; kept: number; token: string }>(
        '/sessions?preview=true',
        'POST',
        payload,
      ),
    prepare: (payload: FormData) => send<ReconSession>('/sessions', 'POST', payload),
    balance: (data: ReconSetup) =>
      send<{ closing: number; snapshot: ReconSnapshot }>('/balance-preview', 'POST', data),
    saveBalance: (data: ReconSetup) => send<ReconSession>('/balances', 'POST', data),
    update: (row: ReconSession, decisions: (ReconChoice & { source: string })[], target?: string) =>
      send<ReconSession>(session(row) + '/decisions', 'PATCH', { decisions, target }, row.version),
    refresh: (row: ReconSession) =>
      send<ReconSession>(session(row) + '/refresh', 'POST', undefined, row.version),
    discard: (row: ReconSession) => send(session(row), 'DELETE', undefined, row.version),
    reopen: (row: ReconSession) =>
      send<ReconSession>(session(row) + '/reopen', 'POST', undefined, row.version),
    review: (row: ReconSession, action: ReconAction) =>
      send<ReconReview>(session(row) + '/review?action=' + action, 'POST', undefined, row.version),
    apply: (row: ReconSession, action: ReconAction, review: ReconReview, key: string) =>
      send<ReconReceipt>(
        session(row) + '/apply?action=' + action,
        'POST',
        { token: review.token, expires: review.expires, confirm: true },
        row.version,
        key,
      ),
    operation: (key: string) => send<ReconReceipt>('/operations/' + encodeURIComponent(key)),
  }
}
export type ReconApi = ReturnType<typeof reconciliationApi>
