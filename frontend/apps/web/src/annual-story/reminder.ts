import { authedGet, authedPost } from '@beecount/api-client'

export type Action = 'claim' | 'view' | 'hide' | 'mute' | 'enable' | 'undo' | 'status'
export type Summary = { entries: number; active: number }
export type Reminder = {
  muted: boolean
  shownYear: number
  shownAt: number
  viewedYear: number
  hiddenYear: number
  granted: boolean
}

// Calendar arithmetic deliberately uses local midnight, including DST changes.
export function invitationYear(now: Date, day = 1): number | null {
  const current = now.getFullYear()
  const start = new Date(current, 0, Math.max(1, Math.min(day, 28)))
  const end = new Date(current, 0, start.getDate() + 31)
  return now >= start && now < end ? current - 1 : null
}

export function shouldShowBar(state: Reminder, year: number, now: Date) {
  const expiry = new Date(state.shownAt)
  expiry.setDate(expiry.getDate() + 7)
  return (
    !state.muted &&
    state.shownYear === year &&
    state.hiddenYear < year &&
    state.viewedYear < year &&
    now < expiry
  )
}

export function getPreview(token: string, ledger: string, year: number, signal: AbortSignal) {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const query = new URLSearchParams({ year: String(year), zone, preview: 'true' })
  return authedGet<Summary | null>(
    '/read/ledgers/' + encodeURIComponent(ledger) + '/annual-story?' + query,
    token,
    signal,
  )
}

export function reminderRequest(token: string, year: number, action: Action, signal: AbortSignal) {
  return authedPost<Reminder>('/profile/annual-reminder', token, { action, year }, undefined, signal)
}
