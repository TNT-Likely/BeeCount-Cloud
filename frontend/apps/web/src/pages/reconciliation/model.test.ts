import { describe, expect, it } from 'vitest'
import type { ReconSession } from '@beecount/api-client'
import { dateLabel, candidates, money, workItems } from './model'
const base = { amount: -2500, at: '2026-12-01T08:00:00Z', label: 'Cafe' }
function sample() {
  return {
    bank: {
      rows: [
        { ...base, source: 'a' },
        { ...base, source: 'b' },
      ],
    },
    aux: { rows: [{ ...base, source: 'w', bank_source: 'a' }] },
    choices: {},
    transactions: {
      a1: { ...base, id: 'a1' },
      a2: { ...base, id: 'a2', at: '2026-12-01T08:02:00Z' },
      income: { ...base, id: 'income', amount: 2500 },
    },
  } as unknown as ReconSession
}
describe('reconciliation', () => {
  it('counts bank and book only until linked', () => {
    const row = sample()
    expect(workItems(row).length).toBe(6)
    row.choices.a = { action: 'link', leg: 'a1' }
    row.choices.w = { action: 'aux', leg: 'a' }
    expect(
      workItems(row)
        .filter((r) => !r.done)
        .map((r) => r.id),
    ).toEqual(['b', 'a2', 'income'])
  })
  it('does not collapse equal purchases or allow a receipt to switch bank IDs', () => {
    const row = sample()
    expect(candidates(workItems(row)[0], row)).toHaveLength(2)
    expect(candidates(workItems(row)[2], row)).toEqual([row.bank.rows[0]])
  })
  it('shows month before day and honors the frozen time zone across midnight', () => {
    const time = '2026-12-31T16:01:00Z'
    expect(dateLabel(time, 'Asia/Shanghai')).toBe('01-01 00:01')
    expect(dateLabel(time, 'UTC')).toBe('12-31 16:01')
  })
  it('keeps cents and the signed difference', () => {
    expect(money(-8000, true)).toBe('−¥80.00')
    expect(money(1, true)).toBe('+¥0.01')
    expect(money(0, true)).toBe('¥0.00')
  })
})
