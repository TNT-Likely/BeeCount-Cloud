import { useCallback, useEffect, useRef, useState, lazy, Suspense } from 'react'
import { Sparkles, ArrowRight, X } from 'lucide-react'
import { useLocale } from '@beecount/ui'
import { useAuth } from '../context/AuthContext'
import { useLedgers } from '../context/LedgersContext'
import {
  getPreview,
  invitationYear,
  reminderRequest,
  shouldShowBar,
  type Action,
  type Summary,
  type Reminder,
} from './reminder'
import cover from './orbit.jpg'

const Launcher = lazy(() =>
  import('../components/dashboard/AnnualReportEntry').then((m) => ({ default: m.AnnualReportLauncher })),
)

type Props = { manual: boolean; close: () => void; eligible: boolean; onHome: boolean }

export function AnnualHost({ manual, close, eligible, onHome }: Props) {
  const { token, sessionUserId } = useAuth()
  const { currentLedger } = useLedgers()
  const { locale, t } = useLocale()
  const [now, setNow] = useState(() => new Date())
  const day = currentLedger?.month_start_day ?? 1
  const year = invitationYear(now, day)
  const ledger = currentLedger?.ledger_id
  const previewKey = JSON.stringify([ledger, year, day])
  const [previewFor, setPreviewFor] = useState<string | null>(null)
  const [summary, setSummary] = useState<Summary | null>(null)
  const [invited, setInvited] = useState<number | null>(null)
  const [state, setState] = useState<Reminder | null>(null)
  const [undo, setUndo] = useState(false)
  const scope = 'beecount.annual.' + sessionUserId
  const [visit, setVisit] = useState(0)
  const initialLedger = useRef(ledger)
  const checked = useRef(-1)
  const revision = useRef(0)
  const queue = useRef<Promise<void>>(Promise.resolve())
  const mounted = useRef(true)
  const dialog = useRef<HTMLDialogElement>(null)

  const currentToken = useRef(token)
  currentToken.current = token

  // Only keep unsent choices locally. A failed claim is never replayed.
  const send = useCallback(
    (action: Action, target: number) => {
      const key = scope + '.pending'
      type Pending = Partial<Record<Action, number>>
      const read = (): Pending => {
        try {
          return JSON.parse(localStorage.getItem(key) || '{}') || {}
        } catch {
          return {}
        }
      }
      const write = (pending: Pending) => {
        try {
          if (Object.keys(pending).length) localStorage.setItem(key, JSON.stringify(pending))
          else localStorage.removeItem(key)
        } catch {
          /* Local persistence can be unavailable in a private window. */
        }
      }
      const pending = read()
      if (action !== 'status' && action !== 'claim') {
        revision.current++
        if (action === 'mute' || action === 'enable' || action === 'undo') {
          delete pending.enable
          delete pending.mute
          delete pending.undo
        }
        pending[action] = Math.max(target, pending[action] ?? 0)
        write(pending)
      }
      const version = revision.current
      const operation = async () => {
        if (!currentToken.current || !sessionUserId || version !== revision.current) return
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 4500)
        try {
          let result: Reminder | undefined
          for (const name of ['view', 'hide', 'mute', 'enable', 'undo'] as const) {
            const y = pending[name]
            if (!y) continue
            result = await reminderRequest(currentToken.current, y, name, controller.signal)
            const rest = read()
            if (rest[name] === y) {
              delete rest[name]
              write(rest)
            }
          }
          if (!result || action === 'claim') {
            if (version !== revision.current) return
            result = await reminderRequest(currentToken.current, target, action, controller.signal)
          }
          if (action !== 'status' || Object.keys(pending).length) {
            try {
              localStorage.setItem(scope + '.change', String(Date.now()))
            } catch {
              /* optional */
            }
          }
          if (version !== revision.current) return
          if (mounted.current) {
            setState(result)
            if (result.muted || result.hiddenYear >= target || result.viewedYear >= target) setSummary(null)
          }
          return result
        } catch {
          return undefined
        } finally {
          clearTimeout(timer)
        }
      }
      const result = queue.current.then(operation)
      queue.current = result.then(() => {})
      return result
    },
    [scope, sessionUserId],
  )

  useEffect(() => {
    mounted.current = true
    const retry = () => {
      try {
        if (localStorage.getItem(scope + '.pending')) void send('status', new Date().getFullYear() - 1)
      } catch {
        /* disabled storage */
      }
    }
    const refresh = () => {
      if (document.visibilityState !== 'visible') {
        setSummary(null)
        return
      }
      const date = new Date()
      setNow(date)
      initialLedger.current = ledger
      setVisit((x) => x + 1)
    }
    const sync = (e: StorageEvent) => {
      if (e.key !== scope + '.change') return
      void send('status', new Date().getFullYear() - 1).then((result) => {
        if (result && !result.muted && result.shownYear === year && previewFor !== previewKey) {
          checked.current = visit + 1
          setVisit((v) => v + 1)
        }
      })
    }
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('storage', sync)
    window.addEventListener('online', retry)

    return () => {
      mounted.current = false
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('storage', sync)
      window.removeEventListener('online', retry)
    }
  }, [scope, send, ledger, visit, previewFor, previewKey, year])

  useEffect(() => {
    setSummary(null)
    setInvited(null)
    if (manual && initialLedger.current !== ledger) close()
    // A ledger change invalidates both the current story and its cover.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ledger])

  useEffect(() => {
    if ((!year || !onHome) && !manual) {
      try {
        if (localStorage.getItem(scope + '.pending')) void send('status', now.getFullYear() - 1)
      } catch {
        /* disabled storage */
      }
    }
  }, [scope, send, year, onHome, manual, now])

  useEffect(() => {
    if (!year || !state || !shouldShowBar(state, year, now)) return
    const expiry = new Date(state.shownAt)
    expiry.setDate(expiry.getDate() + 7)
    const next = Math.min(expiry.getTime(), new Date(year + 1, 0, day + 31).getTime())
    const timer = setTimeout(() => setNow(new Date()), Math.max(0, next - Date.now()) + 100)
    return () => clearTimeout(timer)
  }, [year, day, state, now])

  useEffect(() => {
    if (manual) void send('status', new Date().getFullYear() - 1)
  }, [manual, send])

  useEffect(() => {
    if (!year || !onHome || !ledger || !sessionUserId || !token || manual || invited) {
      setSummary(null)
      if (!onHome || manual || invited) checked.current = visit
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    let idle = true
    const busy = () => {
      idle = false
      checked.current = visit
    }
    const safe = () =>
      idle &&
      !signal.aborted &&
      document.visibilityState === 'visible' &&
      !document.querySelector(
        '[role="dialog"], [role="alertdialog"],dialog[open], [aria-expanded="true"], input:focus, textarea:focus, [contenteditable="true"]:focus',
      )
    const check = async () => {
      if (document.visibilityState !== 'visible') return
      const first = checked.current !== visit && initialLedger.current === ledger
      checked.current = visit
      const status = await send('status', year)
      if (!status || signal.aborted || status.muted || status.viewedYear >= year || status.hiddenYear >= year)
        return
      const bar = shouldShowBar(status, year, new Date())
      if (!bar && (!first || !eligible || !safe() || status.shownYear >= year)) return
      try {
        const preview = await getPreview(token, ledger, year, signal)
        if (!preview?.entries || signal.aborted) return
        setPreviewFor(previewKey)
        if (bar || !safe() || invitationYear(new Date(), day) !== year) return
        const result = await send('claim', year)
        if (result?.granted && safe()) setSummary(preview)
      } catch {
        /* Never interrupt bookkeeping on a slow or older server. */
      }
    }
    if (!eligible) {
      checked.current = visit
      setSummary(null)
    }
    const timer = setTimeout(check, 550)
    const limit = setTimeout(() => controller.abort(), 8000)
    document.addEventListener('pointerdown', busy, true)
    document.addEventListener('keydown', busy, true)
    document.addEventListener('wheel', busy, true)
    return () => {
      clearTimeout(timer)
      clearTimeout(limit)
      controller.abort()
      document.removeEventListener('pointerdown', busy, true)
      document.removeEventListener('keydown', busy, true)
      document.removeEventListener('wheel', busy, true)
    }
  }, [year, onHome, ledger, token, sessionUserId, eligible, invited, manual, visit, send, day, previewKey])

  // A change on a phone does not emit the browser storage event. Recheck only
  // while an active, visible reminder can actually be withdrawn.
  const hasBar = !!(year && state && shouldShowBar(state, year, now))
  useEffect(() => {
    if (!year || !onHome || !hasBar || invited || manual) return
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void send('status', year)
    }, 60000)
    return () => clearInterval(timer)
  }, [year, onHome, hasBar, invited, manual, send])

  useEffect(() => {
    if (!undo) return
    const timer = setTimeout(() => setUndo(false), 8000)
    return () => clearTimeout(timer)
  }, [undo])

  useEffect(() => {
    if (!summary || !eligible) return
    const node = dialog.current
    node?.showModal()
    return () => node?.close()
  }, [summary, eligible])

  const open = () => {
    setSummary(null)
    setInvited(year)
  }
  const change = (
    action: 'mute' | 'enable' | 'undo' | 'hide' | 'view',
    y = year ?? now.getFullYear() - 1,
  ) => {
    setSummary(null)
    setState(
      (s) =>
        s && {
          ...s,
          muted: action === 'mute' || (action !== 'enable' && action !== 'undo' && s.muted),
          hiddenYear:
            action === 'hide'
              ? Math.max(s.hiddenYear, y)
              : action === 'enable'
                ? Math.max(s.shownYear, s.hiddenYear)
                : s.hiddenYear,
          viewedYear: action === 'view' ? Math.max(s.viewedYear, y) : s.viewedYear,
        },
    )
    void send(action, y)
  }
  const visible = year && summary && onHome && !manual && !invited && eligible && previewFor === previewKey
  const privateCard = currentLedger?.is_shared
  const title = privateCard
    ? t('annualReport.inviteQuiet')
    : summary?.entries === 1
      ? t('annualReport.inviteOne')
      : (summary?.entries ?? 0) < 30
        ? t('annualReport.inviteShort')
        : summary?.active === 1
          ? t('annualReport.inviteDay')
          : t('annualReport.inviteDays', { days: summary?.active ?? 0 })
  const closeReport = () => {
    setInvited(null)
    close()
  }
  return (
    <>
      {visible && (
        <dialog
          ref={dialog}
          aria-labelledby="annual-invite-title"
          onCancel={() => setSummary(null)}
          onClick={(e) => {
            if (e.target === e.currentTarget) setSummary(null)
          }}
          className="m-auto w-[calc(100%-24px)] max-w-[372px] overflow-y-auto rounded-[22px] border-0 bg-[#040812] p-0 text-center text-[#fff9e9] shadow-2xl backdrop:bg-black/60 backdrop:backdrop-blur-md"
        >
          <div className="relative">
            <img alt="" src={cover} className="h-[220px] w-full object-cover" />
            <div className="absolute inset-x-0 top-0 h-[220px] bg-gradient-to-b from-black/60 via-transparent via-55% to-[#040812]" />
            <div className="absolute inset-x-3 top-2 flex items-center justify-between">
              <span className="flex items-center gap-1.5 pl-2 text-xs font-semibold tracking-widest text-[#ffda96]">
                <Sparkles size={17} />
                {t('annualReport.inviteName')}
              </span>
              <button
                aria-label={t('common.close')}
                onClick={() => setSummary(null)}
                className="grid h-11 w-11 place-items-center rounded-full bg-black/40"
              >
                <X size={18} />
              </button>
            </div>
            <div className="relative -mt-3 px-6 pb-3">
              <div className="text-xs tracking-widest text-[#ffd595]">
                {t('annualReport.inviteYear', { year })}
              </div>
              <h2
                id="annual-invite-title"
                className="mt-2 font-serif text-[28px] font-semibold leading-tight"
              >
                {title}
              </h2>
              <p className="mt-2 text-sm text-[#c5cbd9]">
                {privateCard || summary.entries === 1
                  ? t('annualReport.invitePrivacy')
                  : t('annualReport.inviteEntries', { entries: summary.entries.toLocaleString(locale) })}
              </p>
              <button
                autoFocus
                onClick={open}
                className="mt-5 flex min-h-12 w-full items-center justify-center gap-3 rounded-2xl bg-gradient-to-r from-[#ffe6b2] to-[#ffc169] text-[15px] font-semibold text-[#281905]"
              >
                {t('annualReport.inviteStart', { year })}
                <ArrowRight size={18} />
              </button>
              <button
                onClick={() => {
                  change('mute')
                  setUndo(true)
                }}
                className="mt-1 min-h-11 text-[13px] text-[#c5cbd9]"
              >
                {t('annualReport.inviteMute')}
              </button>
            </div>
          </div>
        </dialog>
      )}
      {year && hasBar && previewFor === previewKey && !visible && onHome && !manual && !invited && (
        <div className="card mt-2 flex items-center gap-2 pl-4 pr-1 text-sm">
          <Sparkles className="h-4 w-4 text-primary" />
          <span className="flex-1">
            {year} · {t('annualReport.inviteName')}
          </span>
          <button onClick={open} className="min-h-11 px-2 font-medium">
            {t('annualReport.inviteOpen')}
          </button>
          <button
            onClick={() => change('hide')}
            aria-label={t('annualReport.inviteClose')}
            className="grid h-11 w-11 place-items-center"
          >
            <X size={16} />
          </button>
        </div>
      )}
      {undo && (
        <div
          role="status"
          className="fixed bottom-5 left-1/2 z-[110] flex -translate-x-1/2 items-center gap-2 rounded-xl bg-zinc-800 pl-4 pr-2 text-sm text-white shadow-xl"
        >
          {t('annualReport.inviteMuted')}
          <button
            className="min-h-11 px-2 text-amber-200"
            onClick={() => {
              setUndo(false)
              change('undo')
            }}
          >
            {t('annualReport.inviteUndo')}
          </button>
        </div>
      )}
      {(manual || invited) && (
        <Suspense
          fallback={
            <div
              role="dialog"
              className="fixed inset-0 z-[100] grid place-content-center gap-3 bg-black/70 text-white"
            >
              <span>{t('annualReport.inviteWait')}</span>
              <button className="min-h-11" onClick={closeReport}>
                {t('common.close')}
              </button>
            </div>
          }
        >
          <Launcher
            key={ledger}
            onClose={closeReport}
            invitedYear={invited}
            enabled={state ? !state.muted : null}
            onToggle={(enabled) => {
              setUndo(false)
              change(enabled ? 'enable' : 'mute')
            }}
            onViewed={(y) => change('view', y)}
          />
        </Suspense>
      )}
    </>
  )
}
