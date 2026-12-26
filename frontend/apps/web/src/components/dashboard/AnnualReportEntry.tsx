import { useCallback, useEffect, useRef, useState } from 'react'

import { storyDocument } from '../../annual-story/document'
import { fetchAnnualStory, fetchWorkspaceLedgerCounts } from '@beecount/api-client'
import {
  AnnualReportPage,
  fetchAnnualReportData,
  type AnnualReportData,
  ANNUAL_REPORT_TKEY as TKEY,
} from '@beecount/web-features'
import { useLocale } from '@beecount/ui'

import { useAuth } from '../../context/AuthContext'
import { useLedgers } from '../../context/LedgersContext'

export type AnnualReportLauncherProps = {
  open: boolean
  onClose: () => void
}

// Remount on ledger/account changes so an old response cannot reopen a private report.
export function AnnualReportLauncher({ open, onClose }: AnnualReportLauncherProps) {
  const { token, sessionUserId } = useAuth()
  const { activeLedgerId } = useLedgers()
  if (!open || !token || !activeLedgerId) return null
  return <AnnualPicker key={JSON.stringify([sessionUserId, activeLedgerId])} onClose={onClose} />
}

function AnnualPicker({ onClose }: Pick<AnnualReportLauncherProps, 'onClose'>) {
  const { t, locale } = useLocale()
  const { token } = useAuth()
  const { activeLedgerId, currentLedger, currency } = useLedgers()

  const [phase, setPhase] = useState<'picker' | 'loading' | 'report'>('picker')
  const [data, setData] = useState<AnnualReportData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [firstDate, setFirstDate] = useState<Date | null>(null)

  const [immersive, setImmersive] = useState(false)
  const [documentHtml, setDocumentHtml] = useState<string | null>(null)
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])
  const startDay = currentLedger?.month_start_day ?? 1
  const thisYear = new Date().getFullYear()

  useEffect(() => {
    if (!activeLedgerId) return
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
  }, [token, activeLedgerId])

  // A January entry before the custom start day belongs to last year's story.
  const carry = immersive && firstDate && firstDate.getMonth() === 0 && firstDate.getDate() < startDay
  const firstYear = firstDate ? Math.max(1901, firstDate.getFullYear() - (carry ? 1 : 0)) : thisYear
  const yearOptions = Array.from({ length: Math.max(1, thisYear - firstYear + 1) }, (_, i) => thisYear - i)

  const handlePick = useCallback(
    async (year: number) => {
      if (!token || !activeLedgerId) return
      setPhase('loading')
      setError(null)
      const controller = new AbortController()
      request.current = controller
      const timeout = setTimeout(() => controller.abort(), 30000)
      try {
        if (immersive) {
          const [story, { default: template }] = await Promise.all([
            fetchAnnualStory(token, activeLedgerId, year, controller.signal),
            import('../../annual-story/player.html?raw'),
          ])
          if (controller.signal.aborted) throw new Error('Annual story cancelled')
          if (!story) {
            setError(t('annualReport.story.empty'))
            setPhase('picker')
            return
          }
          setDocumentHtml(storyDocument(template, { ...story, locale }, year))
          return
        }
        const ledger = {
          id: activeLedgerId,
          name: currentLedger?.ledger_name || '',
          currency: currency || 'CNY',
        }
        const d = await fetchAnnualReportData(token, ledger, year)
        if (!d.hasSufficientData) {
          setError(`${t(TKEY.insufficientDataTitle)} — ${t(TKEY.insufficientDataBody)}`)
          setPhase('picker')
          return
        }
        setData(d)
        setPhase('report')
      } catch {
        setError(t(TKEY.entryBannerError))
        setPhase('picker')
      } finally {
        clearTimeout(timeout)
      }
    },
    [token, activeLedgerId, currentLedger?.ledger_name, currency, t, immersive, locale],
  )

  if (documentHtml) {
    return (
      <div role="dialog" aria-modal="true" aria-label={t('annualReport.story.title')}
        className="fixed inset-0 z-[100] flex flex-col bg-[#02050c] text-white">
        <div className="flex items-center justify-between px-4 py-2 text-sm">
          <span>{t('annualReport.story.title')}</span>
          <button type="button" onClick={onClose} className="rounded-lg px-3 py-1.5 hover:bg-white/10">
            {t('common.close')}
          </button>
        </div>
        <iframe title={t('annualReport.story.title')} className="min-h-0 w-full flex-1 border-0"
          sandbox="allow-scripts allow-downloads" allowFullScreen referrerPolicy="no-referrer" srcDoc={documentHtml} />
      </div>
    )
  }

  // 报告全屏:覆盖整个页面
  if (phase === 'report' && data) {
    return <AnnualReportPage data={data} onClose={onClose} />
  }

  // Year picker / loading 态:小弹窗
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm" onClick={onClose}>
      <div
        className="w-full max-w-sm rounded-2xl border border-border/60 bg-card p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="mb-1 text-base font-semibold text-foreground">
          {t(TKEY.entryBannerTitle).replace(/^🐝\s*/, '')}
        </h3>
        <div className="my-4 grid grid-cols-2 gap-1 rounded-xl bg-muted p-1">
          {[false, true].map((mode) => (
            <button key={String(mode)} type="button" aria-pressed={mode === immersive}
              disabled={phase === 'loading'} onClick={() => { setImmersive(mode); setError(null) }}
              className={mode === immersive
                ? 'rounded-lg bg-card px-2 py-2 text-sm font-semibold shadow-sm'
                : 'rounded-lg px-2 py-2 text-sm text-muted-foreground'}>
              {t(mode ? 'annualReport.story.title' : 'annualReport.story.classic')}
            </button>
          ))}
        </div>
        <p className="mb-5 text-xs text-muted-foreground">{t(immersive ? 'annualReport.story.hint' : TKEY.entryBannerSubtitle)}</p>

        {phase === 'loading' ? (
          <div className="flex items-center justify-center gap-2 py-6 text-sm text-muted-foreground">
            <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
              <circle cx="12" cy="12" r="9" strokeOpacity="0.3" />
              <path d="M21 12a9 9 0 0 0-9-9" />
            </svg>
            {t(TKEY.entryBannerLoading)}
          </div>
        ) : firstDate === null ? (
          <div className="flex items-center justify-center gap-2 py-6 text-sm text-muted-foreground">
            <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
              <circle cx="12" cy="12" r="9" strokeOpacity="0.3" />
              <path d="M21 12a9 9 0 0 0-9-9" />
            </svg>
          </div>
        ) : (
          <>
            <div className="grid max-h-60 grid-cols-3 gap-2 overflow-y-auto pr-1">
              {yearOptions.map((year, idx) => (
                <button
                  key={year}
                  type="button"
                  onClick={() => handlePick(year)}
                  className={`rounded-xl border px-3 py-3 text-center transition ${
                    idx === 0
                      ? 'border-primary/40 bg-primary/10 text-primary hover:bg-primary/20'
                      : 'border-border/60 text-foreground hover:border-primary/30 hover:bg-primary/10'
                  }`}
                >
                  <div className="text-base font-bold tabular-nums">{year}</div>
                </button>
              ))}
            </div>
            {error && (
              <p className="mt-4 rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {error}
              </p>
            )}
            <div className="mt-5 flex justify-end">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg px-4 py-2 text-xs text-muted-foreground hover:bg-muted"
              >
                {t('dialog.cancel')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
