import { describe, expect, it } from 'vitest'
import { invitationYear, shouldShowBar, type Reminder } from './reminder'

describe('yearly invitation', () => {
  it('starts only after closing and expires on the 32nd calendar day', () => {
    expect(invitationYear(new Date(2026, 11, 31, 23, 59, 59))).toBeNull()
    expect(invitationYear(new Date(2027, 0, 1))).toBe(2026)
    expect(invitationYear(new Date(2027, 1, 1))).toBeNull()
    expect(invitationYear(new Date(2025, 0, 9, 23, 59, 59), 10)).toBeNull()
    expect(invitationYear(new Date(2025, 0, 10), 10)).toBe(2024)
    expect(invitationYear(new Date(2025, 1, 9, 23, 59, 59), 10)).toBe(2024)
    expect(invitationYear(new Date(2025, 1, 10), 10)).toBeNull()
  })

  it('never revives a dismissed, muted, read or expired bar', () => {
    const before = new Date(2027, 0, 8, 9, 59, 59)
    const state: Reminder = {
      shownYear: 2026,
      shownAt: +new Date(2027, 0, 1, 10),
      viewedYear: 0,
      hiddenYear: 0,
      muted: false,
      granted: false,
    }
    expect(shouldShowBar(state, 2026, before)).toBe(true)
    expect(shouldShowBar(state, 2026, new Date(2027, 0, 8, 10))).toBe(false)
    for (const patch of [{ muted: true }, { hiddenYear: 2026 }, { viewedYear: 2026 }, { shownYear: 2025 }]) {
      expect(shouldShowBar({ ...state, ...patch }, 2026, before)).toBe(false)
    }
  })
})
