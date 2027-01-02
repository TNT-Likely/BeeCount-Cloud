import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft, Check, CreditCard, History, Loader2 } from 'lucide-react'
import {
  ApiError,
  reconciliationApi,
  type ReconAction,
  type ReconOptions,
  type ReconRecord,
  type ReconReview,
  type ReconSession,
  type ReconSetup,
} from '@beecount/api-client'
import { Button, useT } from '@beecount/ui'
import { useAuth } from '../../context/AuthContext'
import { Balance, Workbench } from './Workbench'
import { Setup } from './Setup'
import { dateLabel, money } from './model'
import './reconciliation.css'

const root = '/app/accounts/reconcile'
type Approval = { action: ReconAction; review: ReconReview; key: string }
const key = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, '0')).join('')

function Decisions({ row }: { row: ReconSession }) {
  const t = useT()
  return (
    <div className="divide-y divide-border">
      {[...row.bank.rows, ...row.aux.rows].map((line) => {
        const choice = row.choices[line.source]
        const match = choice.action === 'link' && choice.leg ? row.transactions?.[choice.leg] : undefined
        const book = match && row.snapshot.books.find((b) => b.id === match.ledger)
        const receipt =
          choice.action === 'aux' ? row.bank.rows.find((b) => b.source === choice.leg) : undefined
        return (
          <div className="rc-line py-3" key={line.source}>
            <span>
              <b>{line.label || '—'}</b>
              <small className="block">
                {dateLabel(line.at, row.zone)} · {t('recon.action.' + choice.action)}{' '}
                {choice.category_name} {choice.reason ? t('recon.reason.' + choice.reason) : ''}
              </small>
              {match && (
                <small className="block">
                  {[book?.name, match.category, match.label].filter(Boolean).join(' · ')}
                </small>
              )}
              {choice.action === 'create' && choice.note && choice.note !== line.label && (
                <small className="block">
                  {t('recon.note')} · {choice.note}
                </small>
              )}
              {receipt && (
                <small className="block">
                  {t('recon.bank')} #{receipt.line} · {receipt.label}
                </small>
              )}
            </span>
            <strong className={line.amount < 0 ? 'text-expense' : 'text-income'}>
              {money(line.amount, true)}
            </strong>
          </div>
        )
      })}
    </div>
  )
}

export default function ReconciliationPage() {
  const { sessionUserId } = useAuth()
  return <Workspace key={sessionUserId} />
}
function Workspace() {
  const { token, sessionUserId } = useAuth()
  const t = useT()
  const api = useMemo(() => reconciliationApi(token), [token])
  const { id } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  const [options, setOptions] = useState<ReconOptions>()
  const [card, setCard] = useState<string>(location.state?.card || '')
  const [row, setRow] = useState<ReconSession>()
  const [history, setHistory] = useState<ReconRecord[]>([])
  const [showHistory, setShowHistory] = useState(false)
  const [quick, setQuick] = useState<ReconSetup>()
  const [replacement, setReplacement] = useState<ReconSession>()
  const [approval, setApproval] = useState<Approval>()
  const [confirm, setConfirm] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [online, setOnline] = useState(navigator.onLine)
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState('')
  const busyRef = useRef(false)
  const [retry, setRetry] = useState(0)
  const stored = `recon.pending.${sessionUserId}.${id}`
  const explain = useCallback(
    (e: unknown) => {
      const code = e instanceof ApiError ? e.code : 'NETWORK'
      const label = t('recon.error.' + code)
      setError(
        (label.startsWith('recon.') ? t('recon.error.FAIL') : label) +
          (e instanceof ApiError && e.raw ? ' · ' + t('recon.line', { n: e.raw }) : ''),
      )
      if (e instanceof ApiError && [409, 412].includes(e.status)) setApproval(undefined)
    },
    [t],
  )
  useEffect(() => {
    const changed = () => setOnline(navigator.onLine)
    window.addEventListener('online', changed)
    window.addEventListener('offline', changed)
    return () => {
      window.removeEventListener('online', changed)
      window.removeEventListener('offline', changed)
    }
  }, [])
  useEffect(() => {
    let alive = true
    api
      .options()
      .then((o) => {
        if (!alive) return
        setOptions(o)
        setCard((c) => (o.accounts.some((a) => a.id === c) ? c : o.accounts[0]?.id || ''))
      })
      .catch((e) => {
        if (alive) explain(e)
      })
    return () => {
      alive = false
    }
  }, [api, retry, explain])
  useEffect(() => {
    let alive = true
    if (card && options?.accounts.some((a) => a.id === card)) {
      api
        .history(card)
        .then((r) => {
          if (alive) setHistory(r)
        })
        .catch((e) => {
          if (alive) explain(e)
        })
    }
    return () => {
      alive = false
    }
  }, [card, options, showHistory, id, api, retry, explain])
  useEffect(() => {
    let alive = true
    setApproval(undefined)
    setPending('')
    if (!id) {
      setRow(undefined)
      return
    }
    const op = sessionStorage.getItem(stored)
    if (op) setPending(op)
    api
      .get(id)
      .then((value) => {
        if (!alive) return
        setRow(value)
        setCard(value.account)
        if (value.state === 'closed' || value.state === 'reversed') {
          setPending('')
          sessionStorage.removeItem(stored)
        }
      })
      .catch((e) => {
        if (alive) explain(e)
      })
    return () => {
      alive = false
    }
  }, [id, api, stored, retry, explain])
  function run(job: () => Promise<void>) {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError('')
    setMessage('')
    job()
      .catch(explain)
      .finally(() => {
        busyRef.current = false
        setBusy(false)
      })
  }
  function view(sid?: string, account = card) {
    setRow(undefined)
    setError('')
    setApproval(undefined)
    setShowHistory(false)
    setReplacement(undefined)
    setQuick(undefined)
    setCard(account)
    navigate(sid ? root + '/' + sid : root, { replace: true, state: { card: account } })
  }
  function records() {
    view()
    setShowHistory(true)
  }
  function review(action: ReconAction) {
    if (row)
      run(async () => {
        const result = await api.review(row, action)
        setConfirm(false)
        setApproval({ action, review: result, key: key() })
      })
  }
  function recover(operationKey: string) {
    run(async () => {
      try {
        const result = await api.operation(operationKey)
        setRow(await api.get(result.id))
        setApproval(undefined)
        setPending('')
        sessionStorage.removeItem(stored)
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) {
          if (approval?.key === operationKey) {
            setPending('')
            setConfirm(false)
            setMessage(t('recon.retrySame'))
          } else if (id) {
            setRow(await api.get(id))
            setPending('')
            sessionStorage.removeItem(stored)
          }
        } else throw e
      }
    })
  }
  function submit() {
    if (!row || !approval || !confirm) return
    run(async () => {
      const { action, review, key } = approval
      sessionStorage.setItem(stored, key)
      try {
        await api.apply(row, action, review, key)
        setRow(await api.get(row.id))
        sessionStorage.removeItem(stored)
        setPending('')
        setApproval(undefined)
      } catch (e) {
        if (!(e instanceof ApiError) || e.status >= 500) {
          setPending(key)
          return
        }
        sessionStorage.removeItem(stored)
        throw e
      }
    })
  }
  const active = row?.id === id ? row : undefined
  const draft = active?.state === 'draft'
  const cardName = options?.accounts.find((c) => c.id === card)
  const recent = history.find((r) => r.account === card && r.state === 'draft')
  const open = (r: ReconSession) => {
    view(r.id, r.account)
    setRow(r)
  }
  return (
    <main className="rc-work">
      <header className="rc-line">
        <div className="flex min-w-0 items-center gap-2">
          <Button
            aria-label={t('recon.back')}
            variant="ghost"
            size="icon"
            disabled={busy}
            onClick={() =>
              approval
                ? setApproval(undefined)
                : id || showHistory || replacement
                  ? view()
                  : navigate('/app/accounts')
            }
          >
            <ArrowLeft />
          </Button>
          <span className="hidden rounded-xl bg-blue-500/10 p-3 text-blue-500 sm:block">
            <CreditCard />
          </span>
          <div>
            <h1>
              {t(
                approval
                  ? 'recon.review'
                  : showHistory
                    ? 'recon.history'
                    : active && active.state !== 'draft'
                      ? 'recon.report'
                      : 'recon.title',
              )}
            </h1>
            <small>
              {cardName?.name} {cardName?.suffix ? ' · ' + cardName.suffix : ''}{' '}
              {active && <span className="whitespace-nowrap"> / {active.month}</span>}
            </small>
          </div>
        </div>
        {options?.mode !== 'off' && (
          <Button
            disabled={busy || !!pending}
            variant="outline"
            onClick={() => (showHistory ? view() : records())}
          >
            <History />
            {t(showHistory ? 'recon.new' : 'recon.history')}
          </Button>
        )}
      </header>
      {!online && <div className="rc-alert">{t('recon.error.NETWORK')}</div>}
      {error && (
        <div role="alert" className="rc-alert rc-line">
          {error}
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setError('')
              setRetry((n) => n + 1)
            }}
          >
            {t('recon.reload')}
          </Button>
        </div>
      )}
      {message && (
        <div role="status" className="rc-alert">
          {message}
        </div>
      )}
      {pending && (
        <div className="rc-alert rc-line">
          {t('recon.pending')}
          <Button onClick={() => recover(pending)} disabled={busy}>
            {t('recon.verify')}
          </Button>
        </div>
      )}
      {busy && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground" role="status">
          <Loader2 className="animate-spin" />
          {t('recon.busy')}
        </div>
      )}
      {!options || (id && !active) ? (
        !error && <div className="h-24 animate-pulse rounded-xl bg-muted" aria-label={t('recon.busy')} />
      ) : options.mode === 'off' || !options.accounts.length ? (
        <div className="rc-card p-6">
          {t(options.mode === 'off' ? 'recon.error.DISABLED' : 'recon.noCard')}
        </div>
      ) : (
        <fieldset disabled={busy || !online || !!pending} className="min-w-0 space-y-4">
          {showHistory ? (
            <section className="rc-card divide-y divide-border px-4">
              {!history.length && <p className="py-6">{t('recon.noHistory')}</p>}
              {history.map((r) => (
                <button className="rc-line w-full py-4 text-left" key={r.id} onClick={() => view(r.id)}>
                  <span>
                    <b>
                      {r.month} · {t(r.stale ? 'recon.stale' : 'recon.state.' + r.state)}
                    </b>
                    <small className="block">
                      {r.state === 'balance'
                        ? t('recon.onlyBalance')
                        : t('recon.version', { n: r.number })}
                    </small>
                  </span>
                  <span>{money(r.closing)}　›</span>
                </button>
              ))}
            </section>
          ) : !active ? (
            <>
              {recent && !replacement && (
                <div className="rc-alert rc-line">
                  <b>
                    {recent.month} · {t('recon.state.draft')}
                  </b>
                  <Button variant="outline" onClick={() => view(recent.id)}>
                    {t('recon.resume')}
                  </Button>
                </div>
              )}
              <Setup
                options={options}
                api={api}
                card={card}
                setCard={setCard}
                run={run}
                open={open}
                token={token}
                initial={quick}
                replace={replacement}
                fromImport={!!location.state?.fromImport}
                currentScope={location.state?.scope === 'current'}
              />
            </>
          ) : approval ? (
            <section className="rc-card space-y-4 p-4">
              <h2>
                {t(approval.action === 'undo' ? 'recon.undoWarning' : 'recon.confirmTitle', {
                  count: approval.review.created,
                  linked: approval.review.linked,
                })}
              </h2>
              <div className="rounded-xl bg-muted/60 p-4">
                <div className="rc-line">
                  {t('recon.book')}
                  <b>{money(active.snapshot.closing)}</b>
                </div>
                <div className="rc-line">
                  {t('recon.delta')}
                  <b>{money(approval.review.delta * (approval.action === 'undo' ? -1 : 1), true)}</b>
                </div>
                <div className="rc-line">
                  {t('recon.after')}
                  <b>{money(approval.action === 'undo' ? active.before! : active.closing)}</b>
                </div>
                {approval.review.created > 0 && (
                  <p>
                    {t('recon.target')} ·{' '}
                    {active.snapshot.books.find((b) => b.id === active.target)?.name}
                  </p>
                )}
              </div>
              <Decisions row={active} />
              <label className="rc-check">
                <input
                  type="checkbox"
                  checked={confirm}
                  onChange={(e) => setConfirm(e.target.checked)}
                />
                {t(approval.action === 'undo' ? 'recon.confirmUndo' : 'recon.confirm')}
              </label>
              <div className="rc-footer">
                <Button variant="outline" onClick={() => setApproval(undefined)}>
                  {t('recon.back')}
                </Button>
                <Button disabled={!confirm} onClick={submit}>
                  {t(
                    approval.action === 'undo'
                      ? 'recon.undo'
                      : approval.review.created
                        ? 'recon.commit'
                        : 'recon.close',
                    { count: approval.review.created },
                  )}
                </Button>
              </div>
            </section>
          ) : draft ? (
            <Workbench
              row={active}
              options={options}
              save={(source, choice, target) =>
                run(async () =>
                  setRow(await api.update(active, source ? [{ source, ...choice }] : [], target)),
                )
              }
              review={() => review('commit')}
              history={records}
              refresh={() =>
                run(async () => {
                  const updated = await api.refresh(active)
                  setOptions(await api.options())
                  setRow(updated)
                  setMessage(t('recon.updated', { n: updated.invalidated?.length ?? 0 }))
                })
              }
              replace={() => {
                view()
                setReplacement(active)
                setQuick({
                  account: active.account,
                  month: active.month,
                  closing: (active.closing / 100).toFixed(2),
                  zone: active.zone,
                })
              }}
              discard={() => {
                if (window.confirm(t('recon.discardConfirm')))
                  run(async () => {
                    await api.discard(active)
                    records()
                  })
              }}
            />
          ) : (
            <section className="space-y-4">
              <div className="rc-card space-y-2 p-5 text-center">
                {active.state === 'closed' && !active.stale && <Check className="rc-ok mx-auto" />}
                <h2>
                  {t(
                    active.stale && active.state === 'closed'
                      ? 'recon.stale'
                      : 'recon.state.' + active.state,
                  )}
                </h2>
                <p>
                  {t('recon.original')} {money(active.book)} · {t('recon.diff')}{' '}
                  {money(active.closing - active.book, true)}
                </p>
                <small>
                  {active.month} · {active.zone} · {t('recon.version', { n: active.number })}
                </small>
              </div>
              <Balance
                snap={active.snapshot}
                bank={active.closing}
                zone={active.zone}
                opening={active.opening}
              />
              {active.state === 'balance' ? (
                <div className="rc-footer rc-card p-4">
                  <small>{t('recon.onlyBalance')}</small>
                  {options.mode !== 'balance' && (
                    <Button
                      onClick={() => {
                        view()
                        setQuick({
                          account: active.account,
                          month: active.month,
                          zone: active.zone,
                          closing: (active.closing / 100).toFixed(2),
                        })
                      }}
                    >
                      {t('recon.statement')}
                    </Button>
                  )}
                </div>
              ) : (
                <section className="rc-card space-y-3 p-4">
                  <h2>
                    {t('recon.summary', {
                      count: active.count,
                      added: active.created,
                      linked: active.count - active.created,
                    })}
                  </h2>
                  <small>
                    {active.books?.map((b) => b.name).join(' · ')}{' '}
                    {active.created ? ' / ' + active.target_name : ''}
                  </small>
                  <Decisions row={active} />
                  {active.state === 'closed' && options.mode !== 'balance' && (
                    <div className="rc-footer">
                      <Button
                        variant="outline"
                        disabled={options.mode !== 'full' || active.stale}
                        onClick={() => review('undo')}
                      >
                        {t('recon.undo')}
                      </Button>
                      <Button onClick={() => run(async () => open(await api.reopen(active)))}>
                        {t('recon.reopen')}
                      </Button>
                    </div>
                  )}
                </section>
              )}
            </section>
          )}
        </fieldset>
      )}
    </main>
  )
}
