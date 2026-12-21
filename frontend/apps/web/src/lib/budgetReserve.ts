import type { ReadBudgetReserveItem, ReadBudgetUsage } from '@beecount/api-client'

// Compare local calendar dates. Elapsed hours change at DST boundaries.
export function budgetCalendarDays(now: Date, end: Date) {
  const day = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())
  return Math.max(0, (day(end) - day(now)) / 86_400_000)
}

export function budgetReserveForPeriod(usage: ReadBudgetUsage | null | undefined, start: Date, end: Date) {
  if (!usage?.period_start || !usage.period_end) return undefined
  if (Date.parse(usage.period_start) !== start.getTime() || Date.parse(usage.period_end) !== end.getTime()) return undefined
  return usage.recurring_reserve
}

// Preserve the distinction between a legacy aggregate and an empty schedule.
export function reserveItems(
  total: number | null | undefined,
  rows?: readonly ReadBudgetReserveItem[] | null,
): readonly ReadBudgetReserveItem[] | null {
  if (total == null || !Number.isFinite(total) || total < 0 || !Array.isArray(rows)) return null
  let sum = 0
  for (const row of rows) {
    if (typeof row?.name !== 'string' || !row.name.trim() || typeof row.due_date !== 'string'
      || !Number.isFinite(row.amount) || row.amount < 0) return null
    const day = new Date(`${row.due_date}T00:00:00Z`)
    if (!Number.isFinite(day.valueOf()) || day.toISOString().slice(0, 10) !== row.due_date) return null
    sum += row.amount
  }
  return Math.abs(total - sum) < 0.005 ? rows : null
}

/** The original progress and remaining amount always reflect posted transactions. */
export function budgetSummary(
  budget: number,
  used: number,
  daysRemaining: number,
  enabled: boolean,
  reserve?: number | null,
) {
  const remaining = budget - used
  if (enabled && (reserve == null || !Number.isFinite(reserve) || reserve < 0)) {
    return { daysRemaining, dailyAvailable: null, reserved: null, disposable: null }
  }
  const reserved = enabled ? reserve ?? 0 : undefined
  const available = remaining - (reserved ?? 0)
  return {
    daysRemaining,
    dailyAvailable: daysRemaining > 0 ? Math.max(0, available) / daysRemaining : 0,
    reserved,
    disposable: enabled ? available : undefined,
  }
}
