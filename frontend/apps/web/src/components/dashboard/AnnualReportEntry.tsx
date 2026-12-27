import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { fetchAnnualStory, fetchWorkspaceLedgerCounts } from '@beecount/api-client'
import {
  AnnualReportPage,
  fetchAnnualReportData,
  type AnnualReportData,
  ANNUAL_REPORT_TKEY as TKEY,
} from '@beecount/web-features'
import { useLocale } from '@beecount/ui'
import { storyDocument } from '../../annual-story/document'
import { invitationYear } from '../../annual-story/reminder'
import { useAuth } from '../../context/AuthContext'
import { useLedgers } from '../../context/LedgersContext'

export type AnnualReportLauncherProps = {
  onClose: () => void
  invitedYear: number | null
  enabled: boolean | null
  onToggle: (enabled: boolean) => void
  onViewed: (year: number) => void
}

export function AnnualReportLauncher({
  onClose,
  invitedYear,
  enabled,
  onToggle,
  onViewed,
}: AnnualReportLauncherProps) {
  const { t, locale } = useLocale()
  const { token } = useAuth()
  const { activeLedgerId, currentLedger, currency } = useLedgers()
  const [loading, setLoading] = useState(invitedYear !== null)
  const [data, setData] = useState<AnnualReportData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [firstDate, setFirstDate] = useState<Date | null>(null)
  const [immersive, setImmersive] = useState(invitedYear !== null)
  const [player, setPlayer] = useState<{ html: string; year: number; complete: boolean } | null>(null)
  const [failedYear, setFailedYear] = useState<number | null>(null)
  const request = useRef<AbortController | null>(null)
  const modal = useRef<HTMLDialogElement>(null)
  const frame = useRef<HTMLIFrameElement>(null)
  const viewed = useRef(onViewed)
  viewed.current = onViewed
  const startDay = currentLedger?.month_start_day ?? 1
  const thisYear = new Date().getFullYear()
  const preferred = invitationYear(new Date(), startDay) ?? thisYear

  useLayoutEffect(() => {
    const node = modal.current
    node?.showModal()
    return () => node?.close()
  }, [data])

  useEffect(() => {
    if (!activeLedgerId || invitedYear !== null) return
    let cancelled = false
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 15000)
    fetchWorkspaceLedgerCounts(token, { ledgerId: activeLedgerId, signal: controller.signal })
      .then((counts) => {
        if (cancelled) return
        const first = counts.first_tx_at ? new Date(counts.first_tx_at) : new Date()
        setFirstDate(Number.isNaN(first.getTime()) ? new Date() : first)
      })
      .catch(() => {
        if (!cancelled) setFirstDate(new Date())
      })
      .finally(() => clearTimeout(timeout))
    return () => {
      cancelled = true
      controller.abort()
      clearTimeout(timeout)
    }
  }, [token, activeLedgerId, invitedYear])

  const carry = immersive && firstDate && firstDate.getMonth() === 0 && firstDate.getDate() < startDay
  const firstYear = firstDate ? Math.max(1901, firstDate.getFullYear() - (carry ? 1 : 0)) : thisYear
  const yearOptions = Array.from({ length: Math.max(1, thisYear - firstYear + 1) }, (_, i) => thisYear - i)
  if (yearOptions.includes(preferred) && preferred !== thisYear) {
    yearOptions.splice(yearOptions.indexOf(preferred), 1)
    yearOptions.unshift(preferred)
  }

  const fail = useCallback(
    (year: number) => {
      setPlayer(null)
      setLoading(false)
      setFailedYear(year)
      setError(t('annualReport.inviteFailed'))
    },
    [t],
  )

  const handlePick = useCallback(
    async (year: number) => {
      if (!token || !activeLedgerId) return
      setLoading(true)
      setError(null)
      setFailedYear(null)
      request.current?.abort()
      const controller = new AbortController()
      request.current = controller
      const timeout = setTimeout(() => {
        controller.abort()
        if (request.current === controller) fail(year)
      }, 15000)
      try {
        if (immersive) {
          const [story, { default: template }] = await Promise.all([
            fetchAnnualStory(token, activeLedgerId, year, controller.signal),
            import('../../annual-story/player.html?raw'),
          ])
          if (controller.signal.aborted) return
          if (!story) {
            setError(t('annualReport.story.empty'))
            setLoading(false)
            return
          }
          const html = storyDocument(template, { ...story, locale, invited: invitedYear !== null }, year)
          setPlayer({ html, year, complete: story.fullYear === true })
        } else {
          const ledger = {
            id: activeLedgerId,
            name: currentLedger?.ledger_name || '',
            currency: currency || 'CNY',
          }
          const result = await fetchAnnualReportData(token, ledger, year)
          if (controller.signal.aborted) return
          if (!result.hasSufficientData) {
            setError(t(TKEY.insufficientDataTitle) + ' — ' + t(TKEY.insufficientDataBody))
            setLoading(false)
            return
          }
          setData(result)
          if (new Date() >= new Date(year + 1, 0, startDay)) viewed.current(year)
        }
      } catch {
        if (!controller.signal.aborted) fail(year)
      } finally {
        clearTimeout(timeout)
      }
    },
    [
      token,
      activeLedgerId,
      currentLedger?.ledger_name,
      currency,
      t,
      immersive,
      locale,
      invitedYear,
      startDay,
      fail,
    ],
  )

  const pick = useRef(handlePick)
  pick.current = handlePick
  useEffect(() => {
    if (invitedYear !== null) void pick.current(invitedYear)
    return () => request.current?.abort()
  }, [invitedYear])

  // A sandboxed iframe has an opaque origin. Accept only the current player window.
  useLayoutEffect(() => {
    if (!player || !loading) return
    const timeout = setTimeout(() => fail(player.year), 15000)
    const ready = (event: MessageEvent) => {
      if (
        !frame.current ||
        event.source !== frame.current.contentWindow ||
        event.data !== 'annual-story-ready'
      )
        return
      clearTimeout(timeout)
      window.removeEventListener('message', ready)
      setLoading(false)
      if (player.complete) viewed.current(player.year)
    }
    window.addEventListener('message', ready)
    return () => {
      clearTimeout(timeout)
      window.removeEventListener('message', ready)
    }
  }, [player, loading, fail])

  if (data) return <AnnualReportPage data={data} onClose={onClose} />
  const direct = invitedYear !== null
  const showStage = player !== null || (immersive && loading)
  return (
    <dialog
      ref={modal}
      aria-label={t('annualReport.story.title')}
      onCancel={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget && !player) onClose()
      }}
      className={
        'm-auto border-0 p-0 shadow-2xl backdrop:bg-black/60 backdrop:backdrop-blur-sm ' +
        (showStage
          ? 'h-dvh max-h-none w-screen max-w-none bg-[#02050c] text-white'
          : 'w-[calc(100%-2rem)] max-w-sm rounded-2xl bg-card text-foreground')
      }
    >
      {showStage ? (
        <div className="flex h-full flex-col">
          <div className="flex items-center justify-between px-4 text-sm">
            <span>
              {t('annualReport.story.title')}
              {player && ' · ' + player.year}
            </span>
            <button type="button" onClick={onClose} className="min-h-11 rounded-lg px-3 hover:bg-white/10">
              {t('common.close')}
            </button>
          </div>
          <div className="relative min-h-0 flex-1">
            {player && (
              <iframe
                ref={frame}
                title={t('annualReport.story.title')}
                className="block h-full w-full border-0 bg-[#02050c]"
                aria-hidden={loading}
                tabIndex={loading ? -1 : 0}
                sandbox="allow-scripts allow-downloads"
                allowFullScreen
                referrerPolicy="no-referrer"
                srcDoc={player.html}
              />
            )}
            {loading && (
              <div role="status" className="absolute inset-0 grid place-items-center bg-[#02050c] text-sm text-white">
                {t('annualReport.inviteWait')}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="p-5">
          <h3 className="mb-1 text-base font-semibold">
            {direct ? t('annualReport.story.title') : t(TKEY.entryBannerTitle).replace(/^🐝\s*/, '')}
          </h3>
          {!direct && (
            <>
              <div className="my-4 grid grid-cols-2 gap-1 rounded-xl bg-muted p-1">
                {[false, true].map((mode) => (
                  <button
                    key={String(mode)}
                    type="button"
                    aria-pressed={mode === immersive}
                    disabled={loading}
                    onClick={() => {
                      setImmersive(mode)
                      setError(null)
                      setFailedYear(null)
                    }}
                    className={
                      mode === immersive
                        ? 'rounded-lg bg-card px-2 py-2 text-sm font-semibold shadow-sm'
                        : 'rounded-lg px-2 py-2 text-sm text-muted-foreground'
                    }
                  >
                    {t(mode ? 'annualReport.story.title' : 'annualReport.story.classic')}
                  </button>
                ))}
              </div>
              <p className="mb-5 text-xs text-muted-foreground">
                {t(immersive ? 'annualReport.story.hint' : TKEY.entryBannerSubtitle)}
              </p>
            </>
          )}
          {loading || (!direct && !firstDate) ? (
            <p role="status" className="py-6 text-center text-sm text-muted-foreground">
              {t(immersive ? 'annualReport.inviteWait' : TKEY.entryBannerLoading)}
            </p>
          ) : (
            !direct && (
              <div className="grid max-h-60 grid-cols-3 gap-2 overflow-y-auto pr-1">
                {yearOptions.map((year, idx) => (
                  <button
                    key={year}
                    type="button"
                    onClick={() => handlePick(year)}
                    className={
                      'rounded-xl border px-3 py-3 text-center font-bold tabular-nums transition ' +
                      (idx === 0
                        ? 'border-primary/40 bg-primary/10 text-primary hover:bg-primary/20'
                        : 'border-border/60 text-foreground hover:border-primary/30 hover:bg-primary/10')
                    }
                  >
                    {year}
                  </button>
                ))}
              </div>
            )
          )}
          {error && (
            <p role="alert" className="mt-4 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {error}
            </p>
          )}
          {!direct && enabled !== null && (
            <label className="mt-4 flex min-h-11 items-center gap-2 text-sm">
              <input
                type="checkbox"
                role="switch"
                checked={enabled}
                onChange={(e) => onToggle(e.target.checked)}
              />
              {t('annualReport.inviteSetting')}
            </label>
          )}
          <div className="mt-3 flex justify-end gap-2">
            {failedYear !== null && (
              <button
                type="button"
                className="min-h-11 px-3 text-sm font-semibold text-primary"
                onClick={() => handlePick(failedYear)}
              >
                {t('annualReport.inviteRetry')}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="min-h-11 rounded-lg px-4 text-sm text-muted-foreground hover:bg-muted"
            >
              {t(direct ? 'annualReport.inviteReturn' : 'dialog.cancel')}
            </button>
          </div>
        </div>
      )}
    </dialog>
  )
}
