import { useMemo, useState } from 'react'
import {
  ArrowLeftRight,
  Check,
  ChevronRight,
  CreditCard,
  Link2,
  LockKeyhole,
  Plus,
  RotateCcw,
} from 'lucide-react'
import { Button, useT } from '@beecount/ui'
import type {
  ReconChoice,
  ReconLeg,
  ReconLine,
  ReconOptions,
  ReconSession,
  ReconSnapshot,
} from '@beecount/api-client'
import { candidates, dateLabel, money, workItems, type Task } from './model'

export function Balance({
  snap,
  bank,
  delta = 0,
  pending = false,
  zone,
  opening,
}: {
  snap: ReconSnapshot
  bank: number
  delta?: number
  pending?: boolean
  zone: string
  opening?: number
}) {
  const t = useT()
  const diff = bank - snap.closing
  return (
    <section className="rc-card">
      <div className="rc-stats">
        {['closing', 'book', 'diff'].map((key, i) => (
          <div key={key}>
            <small>{t('recon.' + key)}</small>
            <strong className={i === 2 ? (diff ? 'rc-warn' : 'rc-ok') : ''}>
              {money([bank, snap.closing, diff][i], i === 2)}
            </strong>
          </div>
        ))}
      </div>
      <details className="border-t border-border px-3 py-2 sm:px-5">
        <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 text-xs">
          <span className={diff || pending ? 'rc-warn' : 'rc-ok'}>
            {delta
              ? t('recon.estimated', { amount: money(diff - delta, true) })
              : diff
                ? t(diff < 0 ? 'recon.less' : 'recon.more', { amount: money(Math.abs(diff)) })
                : t(pending ? 'recon.offset' : 'recon.equal')}
          </span>
          <span>{t('recon.calculation')} ﹀</span>
        </summary>
        <div className="mt-3 space-y-2 border-t border-border py-2 text-sm">
          <p>
            {t('recon.scope')} · {zone}
          </p>
          {opening != null && (
            <div className="rc-line">
              {t('recon.opening')}
              <b>{money(opening)}</b>
            </div>
          )}
          <div className="rc-line">
            {t('recon.bookOpening')}
            <b>{money(snap.opening)}</b>
          </div>
          {snap.books.map((b) => (
            <div key={b.id} className="rc-line">
              {b.name}
              <span>{money(b.movement, true)}</span>
            </div>
          ))}
          <small>{t('recon.formula')}</small>
        </div>
      </details>
    </section>
  )
}

function Value({ v }: { v: number }) {
  return <strong className={v < 0 ? 'text-expense' : 'text-income'}>{money(v, true)}</strong>
}

function Evidence({
  item,
  row,
  options,
  decide,
  later,
}: {
  item: Task
  row: ReconSession
  options: ReconOptions
  decide: (action: ReconChoice) => void
  later: () => void
}) {
  const t = useT()
  const { line, kind, id } = item
  const choice = row.choices[id]
  const possible = useMemo(() => candidates(item, row), [id, row])
  const bank = kind === 'bank'
  const [selection, setSelection] = useState('')
  const [category, setCategory] = useState('')
  const [note, setNote] = useState(line.label)
  const [reason, setReason] = useState('')
  const [limit, setLimit] = useState(5)
  const [adding, setAdding] = useState(false)
  const [checked, setChecked] = useState(false)
  const linked = choice?.leg
  const used = new Set(
    Object.values(row.choices)
      .filter((x) => x.action === 'link')
      .map((x) => x.leg),
  )
  const blocked = (r: ReconLine | ReconLeg) => 'id' in r && used.has(r.id)
  const keyOf = (r: ReconLine | ReconLeg) => ('id' in r ? r.id : r.source)
  const chosen =
    selection || (!adding && possible.length === 1 && !blocked(possible[0]) ? keyOf(possible[0]) : '')
  const canAdd =
    bank && !line.restricted && row.snapshot.books.some((b) => b.writable && b.id === row.target)
  const bookOnly = kind === 'book'
  const hints = bank ? row.nearby.filter((v) => v.amount === line.amount) : []
  const showAdd = canAdd && (adding || !possible.length)
  const target = row.snapshot.books.find((b) => b.id === row.target)
  const linkedAux = row.aux.rows.filter((r) => row.choices[r.source]?.leg === line.source)
  const sourceName = bank ? t('recon.bank') : bookOnly ? t('recon.bookOnly') : t('recon.' + row.wallet)
  const title = item.done
    ? t('recon.action.' + choice.action)
    : bookOnly
      ? t('recon.bookOnly')
      : showAdd
        ? t('recon.missing')
        : possible.length > 1
          ? t('recon.multiple')
          : possible.length
            ? t('recon.similar')
            : t('recon.unresolved')
  return (
    <section className="space-y-3 p-3 sm:p-4">
      <h3 className="font-semibold">{title}</h3>
      <div className="rc-proof bg-muted/60">
        <small>
          {sourceName} {bank && row.snapshot.suffix ? ' · ' + row.snapshot.suffix : ''}{' '}
          {line.line ? ' · #' + line.line : ''}
        </small>
        <div className="rc-line">
          <b>{line.label || '—'}</b>
          <Value v={line.amount} />
        </div>
        <small>{dateLabel(line.at, row.zone)}</small>
        {linkedAux.map((a) => (
          <div key={a.source} className="mt-2 border-t border-dashed border-border pt-2 text-xs">
            <Link2 className="mr-1 inline" />
            {t('recon.' + row.wallet)} · {a.label} · {dateLabel(a.at, row.zone)}
          </div>
        ))}
      </div>
      {choice?.action === 'defer' && (
        <p className="rc-alert">
          {t('recon.deferred')} · {t('recon.reason.' + choice.reason)}
        </p>
      )}
      {bank && line.restricted && <p className="rc-alert">{t('recon.restricted')}</p>}
      {!item.done && hints.length > 0 && (
        <details className="rc-alert">
          <summary>{t('recon.nearby', { count: hints.length })}</summary>
          {hints.map((h, i) => (
            <p key={i}>
              {t('recon.' + h.reason)} · {h.book} · {dateLabel(h.at, row.zone)} {h.label}
            </p>
          ))}
        </details>
      )}
      {!bookOnly &&
        !adding &&
        possible
          .filter((r) => !item.done || keyOf(r) === linked)
          .slice(0, limit)
          .map((r) => {
            const ledger = 'id' in r
            const disabled = !item.done && blocked(r)
            return (
              <button
                type="button"
                className="rc-choice w-full"
                key={keyOf(r)}
                aria-pressed={(item.done ? linked : chosen) === keyOf(r)}
                disabled={disabled || item.done}
                onClick={() => setSelection(keyOf(r))}
              >
                <span className="min-w-0 flex-1">
                  <small>
                    {ledger
                      ? row.snapshot.books.find((b) => b.id === r.ledger)?.name
                      : t('recon.bank') + ' #' + r.line}{' '}
                    · {t('recon.sameAmount')}
                  </small>
                  <span className="rc-line">
                    <b>{r.label || '—'}</b>
                    <Value v={r.amount} />
                  </span>
                  <small>
                    {dateLabel(r.at, row.zone)}{' '}
                    {ledger && [r.category, r.tags].filter(Boolean).join(' · ')}{' '}
                    {disabled ? t('recon.taken') : ''}
                  </small>
                </span>
              </button>
            )
          })}
      {!item.done && !adding && !bookOnly && possible.length > limit && (
        <Button variant="outline" onClick={() => setLimit(limit + 20)}>
          {t('recon.load')}
        </Button>
      )}
      {item.done ? (
        <div className="rc-footer">
          <span className="text-sm">
            {choice.action === 'create'
              ? choice.category_name + ' · ' + choice.note
              : choice.action === 'exclude'
                ? t('recon.reason.' + choice.reason)
                : t('recon.noChange')}
          </span>
          <Button variant="outline" onClick={() => decide({ action: 'remove' })}>
            <RotateCcw />
            {t('recon.unpick')}
          </Button>
        </div>
      ) : (
        <>
          {showAdd && (
            <div className="rc-proof space-y-2">
              <small>
                {t('recon.target')} · {target?.name}
              </small>
              <label>
                {t('recon.category')}
                <select value={category} onChange={(e) => setCategory(e.target.value)}>
                  <option value="">—</option>
                  {options.categories
                    .filter((c) => c.kind === (line.amount < 0 ? 'expense' : 'income'))
                    .map((c) => (
                      <option value={c.id} key={c.id}>
                        {[c.parent, c.name].filter(Boolean).join(' / ')}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                {t('recon.note')}
                <input maxLength={100} value={note} onChange={(e) => setNote(e.target.value)} />
              </label>
              {(possible.length > 0 || hints.length > 0) && (
                <label className="rc-check">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) => setChecked(e.target.checked)}
                  />
                  {t('recon.newCheck')}
                </label>
              )}
            </div>
          )}
          {canAdd && possible.length > 0 && (
            <button
              className="rc-link"
              onClick={() => {
                setAdding(!adding)
                setChecked(false)
              }}
            >
              {t(adding ? 'recon.backCandidates' : 'recon.different')}
            </button>
          )}
          <div className="rc-footer">
            <Button variant="ghost" onClick={later}>
              {t('recon.later')}
            </Button>
            {showAdd ? (
              <Button
                disabled={!category || ((possible.length > 0 || hints.length > 0) && !checked)}
                onClick={() => decide({ action: 'create', category, note })}
              >
                <Plus />
                {t(line.amount < 0 ? 'recon.addExpense' : 'recon.addIncome')}
              </Button>
            ) : (
              !bookOnly &&
              possible.length > 0 && (
                <Button
                  disabled={!chosen}
                  onClick={() => decide({ action: bank ? 'link' : 'aux', leg: chosen })}
                >
                  <Link2 />
                  {t(bank ? 'recon.link' : 'recon.attach')}
                </Button>
              )
            )}
          </div>
          <details>
            <summary className="cursor-pointer text-xs text-muted-foreground">
              {t('recon.question')}
            </summary>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <select
                aria-label={t('recon.question')}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              >
                <option value="">—</option>
                {(kind === 'aux'
                  ? ['other_card', 'unrelated', 'amount']
                  : ['duplicate', 'account', 'transfer', 'amount', 'transit']
                ).map((k) => (
                  <option value={k} key={k}>
                    {t('recon.reason.' + k)}
                  </option>
                ))}
              </select>
              <Button
                variant="outline"
                disabled={!reason}
                onClick={() =>
                  decide({
                    action: ['other_card', 'unrelated'].includes(reason) ? 'exclude' : 'defer',
                    reason,
                  })
                }
              >
                {t(['other_card', 'unrelated'].includes(reason) ? 'recon.exclude' : 'recon.defer')}
              </Button>
            </div>
          </details>
        </>
      )}
    </section>
  )
}
export function Workbench({
  row,
  options,
  save,
  review,
  history,
  refresh,
  replace,
  discard,
}: {
  row: ReconSession
  options: ReconOptions
  save: (source: string, action: ReconChoice, target?: string) => void
  review: () => void
  history: () => void
  refresh: () => void
  replace: () => void
  discard: () => void
}) {
  const t = useT()
  const tasks = useMemo(() => workItems(row), [row])
  const [tab, setTab] = useState(0)
  const [focus, setFocus] = useState('')
  const [limit, setLimit] = useState(50)
  const left = tasks.filter((i) => !i.done)
  const list = tasks.filter((i) => tab === 2 || (tab === 0 ? !i.done : i.done))
  const item = list.find((i) => i.id === focus) || list[0]
  const displayed = Math.max(limit, list.indexOf(item) + 1)
  const stale = row.blockers.includes('STALE')
  const unresolved = left.length
  const bankNet = row.bank.rows.reduce((a, r) => a + r.amount, 0)
  return (
    <>
      <Balance
        snap={row.snapshot}
        bank={row.closing}
        opening={row.opening}
        zone={row.zone}
        delta={row.delta}
        pending={!!unresolved}
      />
      {stale && <div className="rc-alert">{t('recon.error.STALE')}</div>}
      <details className="rc-card px-4 py-3 text-sm">
        <summary className="cursor-pointer">
          {t('recon.scopeDetail', { bank: row.count, aux: row.aux.rows.length })} · {t('recon.target')}{' '}
          {row.snapshot.books.find((b) => b.id === row.target)?.name || '—'}
        </summary>
        <p className="my-2">
          {money(row.opening)} + ({money(bankNet, true)}) = {money(row.opening + bankNet)}
        </p>
        {[row.bank, row.aux].map((file, i) => (
          <div key={i}>
            {file.skipped.map((s) => (
              <small className="block" key={s.line}>
                {t(i ? 'recon.aux' : 'recon.bank')} #{s.line} · {t('recon.' + s.reason)}
              </small>
            ))}
          </div>
        ))}
        <label>
          {t('recon.target')}
          <select
            value={row.target}
            disabled={stale}
            onChange={(e) => save('', { action: 'remove' }, e.target.value)}
          >
            <option disabled value="">
              —
            </option>
            {row.snapshot.books
              .filter((b) => b.writable)
              .map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
          </select>
        </label>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="outline" onClick={replace}>
            {t('recon.replace')}
          </Button>
          <Button variant="ghost" onClick={discard}>
            {t('recon.discard')}
          </Button>
        </div>
      </details>
      <section className="rc-card">
        <div className="rc-tabs">
          {['waiting', 'handled', 'all'].map((k, i) => (
            <button
              key={k}
              aria-pressed={tab === i}
              onClick={() => {
                setTab(i)
                setFocus('')
                setLimit(50)
              }}
            >
              {t('recon.' + k)} <span>{[unresolved, tasks.length - unresolved, tasks.length][i]}</span>
            </button>
          ))}
          <button className="ml-auto" aria-label={t('recon.refresh')} onClick={refresh}>
            <RotateCcw />
            <span className="hidden sm:inline">{t('recon.refresh')}</span>
          </button>
        </div>
        {item ? (
          <div className="rc-desk">
            <div className="rc-list">
              {list.slice(0, displayed).map((r) => (
                <button key={r.id} aria-pressed={r === item} onClick={() => setFocus(r.id)}>
                  {r.done ? (
                    <Check className="rc-ok" />
                  ) : r.kind === 'bank' ? (
                    <CreditCard />
                  ) : r.kind === 'aux' ? (
                    <Link2 />
                  ) : (
                    <ArrowLeftRight />
                  )}
                  <span className="flex-1 truncate">
                    <b>{r.line.label || '—'}</b>
                    <small className="block">{dateLabel(r.line.at, row.zone)}</small>
                  </span>
                  <span className="text-right">
                    <Value v={r.line.amount} />
                    <small className="block">
                      {r.done
                        ? t('recon.action.' + row.choices[r.id].action)
                        : row.choices[r.id]?.action === 'defer'
                          ? t('recon.deferred')
                          : t('recon.kind.' + r.kind)}
                    </small>
                  </span>
                </button>
              ))}
              {displayed < list.length && (
                <button onClick={() => setLimit(displayed + 50)}>{t('recon.load')}</button>
              )}
              <p className="hidden p-4 text-xs text-muted-foreground md:block">
                <LockKeyhole className="mr-1 inline" />
                {t('recon.private')}
              </p>
            </div>
            <fieldset disabled={stale} className="min-w-0">
              <Evidence
                key={item.id + ':' + row.version}
                item={item}
                row={row}
                options={options}
                later={() => setFocus(list[(list.indexOf(item) + 1) % list.length].id)}
                decide={(action) => {
                  save(item.id, action)
                  setFocus('')
                }}
              />
            </fieldset>
          </div>
        ) : (
          <div className="space-y-3 px-4 py-10 text-center">
            <h2>{t(unresolved ? 'recon.none' : 'recon.doneChoices')}</h2>
            <Button variant="outline" onClick={() => setTab(2)}>
              {t('recon.all')}
            </Button>
          </div>
        )}
        <div className="rc-footer border-t border-border p-4">
          <div aria-live="polite">
            <b>{t('recon.remaining', { count: unresolved })}</b>
            <small className="block">
              {row.blockers.length
                ? t('recon.error.' + row.blockers[0])
                : options.mode === 'full'
                  ? t('recon.saved')
                  : t('recon.readOnly')}
            </small>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={history}>
              {t('recon.save')}
            </Button>
            <Button disabled={!!row.blockers.length || options.mode !== 'full'} onClick={review}>
              {t('recon.review')}
              <ChevronRight />
            </Button>
          </div>
        </div>
      </section>
    </>
  )
}
