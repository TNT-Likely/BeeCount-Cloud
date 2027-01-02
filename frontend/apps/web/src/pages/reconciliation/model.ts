import type { ReconLeg, ReconLine, ReconSession } from '@beecount/api-client'

export function money(fen: number, signed = false) {
  const sign = fen < 0 ? '−' : signed && fen > 0 ? '+' : ''
  return (
    sign +
    '¥' +
    (Math.abs(fen) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  )
}
let dateFormatter: Intl.DateTimeFormat | undefined
let lastZone = ''
export function dateLabel(iso: string, zone: string) {
  if (!dateFormatter || zone !== lastZone) {
    dateFormatter = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
    lastZone = zone
  }
  const parts = Object.fromEntries(
    dateFormatter.formatToParts(new Date(iso)).map((p) => [p.type, p.value]),
  )
  return parts.month + '-' + parts.day + ' ' + parts.hour + ':' + parts.minute
}
export function lastMonth() {
  const now = new Date()
  const last = new Date(now.getFullYear(), now.getMonth() - 1, 1)
  return `${last.getFullYear()}-${String(last.getMonth() + 1).padStart(2, '0')}`
}
export type Task = { id: string; kind: 'bank' | 'aux' | 'book'; line: ReconLine; done: boolean }
export function workItems(row: ReconSession) {
  const occupied = new Set(
    Object.values(row.choices)
      .filter((c) => c.action === 'link')
      .map((c) => c.leg),
  )
  const out: Task[] = []
  for (const kind of ['bank', 'aux'] as const) {
    for (const line of row[kind].rows) {
      const choice = row.choices[line.source]
      out.push({ id: line.source, kind, line, done: !!choice && choice.action !== 'defer' })
    }
  }
  for (const leg of Object.values(row.transactions)) {
    if (!occupied.has(leg.id))
      out.push({
        id: leg.id,
        kind: 'book',
        done: false,
        line: { ...leg, source: leg.id, line: 0, exact: false, restricted: false },
      })
  }
  return out
}

export function candidates(item: Task, row: ReconSession): (ReconLeg | ReconLine)[] {
  const line = item.line
  const items: (ReconLeg | ReconLine)[] =
    item.kind === 'bank' ? Object.values(row.transactions) : row.bank.rows
  const normalized = (s: string) => s.toLowerCase().replace(/[\s·.\-_]/g, '')
  const merchant = normalized(line.label)
  const score = (r: ReconLine | ReconLeg) => {
    const name = normalized(r.label)
    const same = !!(merchant && name) && (merchant.includes(name) || name.includes(merchant))
    return Math.abs(Date.parse(r.at) - Date.parse(line.at)) + (same ? 0 : 86400000)
  }
  return items
    .filter(
      (t) =>
        t.amount === line.amount &&
        (!line.bank_source || ('source' in t && t.source === line.bank_source)),
    )
    .sort((a, b) => score(a) - score(b))
}
