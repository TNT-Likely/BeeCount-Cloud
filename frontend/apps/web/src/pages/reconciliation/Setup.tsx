import { useEffect, useRef, useState } from 'react'
import { Banknote, FileSpreadsheet, Link2 } from 'lucide-react'
import type {
  ReconOptions,
  ReconColumns,
  ReconSession,
  ReconApi,
  ReconSetup,
} from '@beecount/api-client'
import { Button, useT } from '@beecount/ui'
import { lastMonth } from './model'
import { takeStatement } from './handoff'

export type Run = (job: () => Promise<void>) => void
type Upload = { file: File; preview: ReconColumns }
function Columns({ entry, change, aux }: { entry: Upload; change: (e: Upload) => void; aux: boolean }) {
  const t = useT()
  const { headers, mapping, sample, count } = entry.preview
  const valid = !!mapping.date && (!!mapping.amount || (!!mapping.income && !!mapping.expense))
  return (
    <details className="mt-3" open={!valid || undefined}>
      <summary className="cursor-pointer text-sm font-medium">
        {t('recon.fields', { count })} · {valid ? t('recon.check') : t('recon.error.MAPPING')}
      </summary>
      <div className="mt-2 divide-y divide-border">
        {Object.keys(mapping)
          .filter((key) => key !== 'bank_id' || aux)
          .map((key) => {
            const selected = mapping[key]
            return (
              <label key={key} className="grid grid-cols-[2fr_3fr] items-center gap-2 py-2">
                <span>
                  {t('recon.col.' + key)}
                  <small className="block truncate text-muted-foreground">
                    {sample[headers.indexOf(selected)] || '—'}
                  </small>
                </span>
                <select
                  value={selected}
                  onChange={(e) =>
                    change({
                      ...entry,
                      preview: { ...entry.preview, mapping: { ...mapping, [key]: e.target.value } },
                    })
                  }
                >
                  <option value="">—</option>
                  {headers.map((h) => (
                    <option key={h}>{h}</option>
                  ))}
                </select>
              </label>
            )
          })}
      </div>
    </details>
  )
}

export function Setup({
  options,
  api,
  card,
  setCard,
  initial,
  run,
  open,
  token,
  fromImport,
  replace,
  currentScope,
}: {
  options: ReconOptions
  api: ReconApi
  card: string
  setCard: (id: string) => void
  initial?: ReconSetup
  run: Run
  open: (r: ReconSession) => void
  token: string
  fromImport: boolean
  replace?: ReconSession
  currentScope: boolean
}) {
  const t = useT()
  const [statement, setStatement] = useState(options.mode !== 'balance')
  const [month, setMonth] = useState(initial?.month ?? lastMonth())
  const [zone, setZone] = useState(
    initial?.zone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai',
  )
  const [opening, setOpening] = useState(replace ? (replace.opening / 100).toFixed(2) : '')
  const [closing, setClosing] = useState(initial?.closing || '')
  const [target, setTarget] = useState(
    replace?.target || options.books.find((b) => b.writable)?.id || '',
  )
  const [bank, setBank] = useState<Upload>()
  const [aux, setAux] = useState<Upload>()
  const [wallet, setWallet] = useState(replace?.wallet || 'wechat')
  const [posted, setPosted] = useState(false)
  const [zero, setZero] = useState(false)
  const [checked, setChecked] = useState(false)
  const [replaceChecked, setReplaceChecked] = useState(false)
  const [diff, setDiff] = useState<Awaited<ReturnType<ReconApi['replacement']>>>()
  useEffect(() => {
    setDiff(undefined)
    setReplaceChecked(false)
  }, [bank, aux, zone, month, closing, opening, target, posted, wallet, zero])
  const handoff = useRef(false)
  const upload = (file: File | undefined, extra: boolean) => {
    const put = extra ? setAux : setBank
    put(undefined)
    setChecked(false)
    if (file) run(async () => put({ file, preview: await api.columns(file) }))
  }
  useEffect(() => {
    if (!fromImport || handoff.current) return
    handoff.current = true
    upload(takeStatement(token), false)
  }, [fromImport, token])
  const submit = () => {
    const base = { account: card, month, zone, closing }
    run(async () => {
      if (!statement) {
        open(await api.saveBalance(base))
        return
      }
      if (!bank) return
      const payload = new FormData()
      payload.set('bank', bank.file)
      if (aux) payload.set('aux', aux.file)
      payload.set(
        'settings',
        JSON.stringify({
          ...base,
          target,
          opening,
          wallet,
          bank_fields: bank.preview.mapping,
          aux_fields: aux?.preview.mapping,
          complete: checked,
          posted_only: posted,
          zero_activity: zero,
          replace_id: replace?.id,
          replace_version: replace?.version,
          replacement_token: diff?.token,
        }),
      )
      if (replace && !diff) {
        setDiff(await api.replacement(payload))
        return
      }
      open(await api.prepare(payload))
    })
  }
  return (
    <section className="rc-card space-y-4 p-4 sm:p-5">
      {!replace && options.mode !== 'balance' && (
        <div className="grid gap-2 sm:grid-cols-2">
          {[false, true].map((mode) => (
            <button
              key={String(mode)}
              type="button"
              aria-pressed={statement === mode}
              className="rc-choice"
              onClick={() => setStatement(mode)}
            >
              {mode ? <FileSpreadsheet /> : <Banknote />}
              <span>
                <strong>{t(mode ? 'recon.statement' : 'recon.quick')}</strong>
                <span className="block text-xs text-muted-foreground">
                  {t(mode ? 'recon.statementHelp' : 'recon.quickHelp')}
                </span>
              </span>
            </button>
          ))}
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-3">
        <label>
          {t('recon.card')}
          <select
            disabled={!!replace}
            value={card}
            onChange={(e) => {
              setCard(e.target.value)
              setChecked(false)
            }}
          >
            {options.accounts.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} {c.suffix ? '· ' + c.suffix : ''}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('recon.month')}
          <input
            disabled={!!replace}
            type="month"
            value={month}
            onChange={(e) => {
              setMonth(e.target.value)
              setChecked(false)
            }}
          />
        </label>
        <label>
          {t('recon.zone')}
          <input
            value={zone}
            disabled={!!replace}
            onChange={(e) => {
              setZone(e.target.value)
              setChecked(false)
            }}
          />
        </label>
      </div>
      <div className="rounded-xl bg-muted/60 p-3 text-sm">
        <strong>{t('recon.scope')}</strong> · {options.books.map((b) => b.name).join('、')}
        <p className="mt-1 text-xs text-muted-foreground">
          {currentScope ? t('recon.switchScope') + ' ' : ''}
          {t('recon.scopeHelp')}
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {statement && (
          <label>
            {t('recon.opening')} (¥)
            <input
              inputMode="decimal"
              value={opening}
              onChange={(e) => {
                setOpening(e.target.value)
                setChecked(false)
              }}
              placeholder="0.00"
            />
          </label>
        )}
        <label>
          {t('recon.closing')} (¥)
          <input
            inputMode="decimal"
            value={closing}
            onChange={(e) => {
              setClosing(e.target.value)
              setChecked(false)
            }}
            placeholder="0.00"
          />
        </label>
      </div>
      {statement && (
        <>
          <div className="grid items-start gap-3 sm:grid-cols-2">
            {[false, true].map((extra) => {
              const value = extra ? aux : bank
              return (
                <div className="rc-card min-w-0 p-3" key={String(extra)}>
                  <div className="mb-2 flex items-center gap-2 font-medium">
                    {extra ? <Link2 /> : <FileSpreadsheet />}
                    {t(extra ? 'recon.aux' : 'recon.bank')}
                  </div>
                  {extra && (
                    <select
                      aria-label={t('recon.wallet')}
                      value={wallet}
                      onChange={(e) => {
                        setWallet(e.target.value)
                        setChecked(false)
                      }}
                    >
                      <option value="wechat">{t('recon.wechat')}</option>
                      <option value="alipay">{t('recon.alipay')}</option>
                    </select>
                  )}
                  <label className="rc-upload mt-2 min-h-11 cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-border px-3 py-2 hover:bg-muted focus-within:ring-2 focus-within:ring-primary">
                    <input
                      type="file"
                      className="sr-only"
                      accept=".csv,text/csv"
                      aria-label={t(extra ? 'recon.aux' : 'recon.bank')}
                      onChange={(e) => {
                        upload(e.target.files?.[0], extra)
                        e.target.value = ''
                      }}
                    />
                    <FileSpreadsheet />
                    <span className="break-all">{value ? value.file.name : t('recon.selectCsv')}</span>
                  </label>
                  {value && (
                    <>
                      <Columns
                        entry={value}
                        change={(v) => {
                          ;(extra ? setAux : setBank)(v)
                          setChecked(false)
                        }}
                        aux={extra}
                      />
                      {extra && (
                        <Button size="sm" variant="ghost" onClick={() => setAux(undefined)}>
                          {t('recon.removeFile')}
                        </Button>
                      )}
                    </>
                  )}
                </div>
              )
            })}
          </div>
          <p className="text-xs text-muted-foreground">{t('recon.csvHelp')}</p>
          <label>
            {t('recon.target')}
            <select
              value={target}
              onChange={(e) => {
                setTarget(e.target.value)
                setChecked(false)
              }}
            >
              <option value="">{t('recon.onlyLink')}</option>
              {options.books
                .filter((b) => b.writable)
                .map((b) => (
                  <option value={b.id} key={b.id}>
                    {b.name}
                  </option>
                ))}
            </select>
          </label>
          {((bank && !bank.preview.mapping.status) || (aux && !aux.preview.mapping.status)) && (
            <label className="rc-check">
              <input type="checkbox" checked={posted} onChange={(e) => setPosted(e.target.checked)} />
              {t('recon.postedOnly')}
            </label>
          )}
          <label className="rc-check">
            <input type="checkbox" checked={zero} onChange={(e) => setZero(e.target.checked)} />
            {t('recon.zero')}
          </label>
          <label className="rc-check">
            <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
            {t('recon.attest')}
          </label>
          {replace && diff && (
            <div className="rc-alert">
              <p>
                {t('recon.changes', {
                  added: diff.added,
                  removed: diff.removed,
                  changed: diff.changed,
                  kept: diff.kept,
                })}
              </p>
              <label className="rc-check">
                <input
                  type="checkbox"
                  checked={replaceChecked}
                  onChange={(e) => setReplaceChecked(e.target.checked)}
                />
                {t('recon.replaceConfirm')}
              </label>
            </div>
          )}
        </>
      )}
      <div className="rc-footer">
        <small>{t(statement ? 'recon.noWrites' : 'recon.onlyBalance')}</small>
        <Button
          disabled={
            !card ||
            !month ||
            !closing ||
            !zone ||
            (statement && (!bank || !opening || !checked || (!!diff && !replaceChecked)))
          }
          onClick={submit}
        >
          {t(
            replace
              ? diff
                ? 'recon.replace'
                : 'recon.previewChanges'
              : statement
                ? 'recon.start'
                : 'recon.compare',
          )}
        </Button>
      </div>
    </section>
  )
}
