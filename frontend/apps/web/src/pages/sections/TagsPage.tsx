import { useCallback, useEffect, useMemo, useState } from 'react'

import {
  createTag,
  submitTagCommand,
  type TagCommand, type TagImpact,
  fetchWorkspaceTags,
  updateTag,
  type WorkspaceTag,
} from '@beecount/api-client'
import {
  Button, Checkbox, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle,
  Label, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, useT, useToast,
} from '@beecount/ui'
import {
  TagsPanel,
  tagDefaults,
  type TagForm,
} from '@beecount/web-features'

import { newOperationId } from '../../lib/operationId'
import { dispatchOpenDetailTag } from '../../lib/txDialogEvents'
import { useLedgerWrite } from '../../app/useLedgerWrite'
import { useAuth } from '../../context/AuthContext'
import { useLedgers } from '../../context/LedgersContext'
import { usePageCache } from '../../context/PageDataCacheContext'
import { useSyncRefresh } from '../../context/SyncSocketContext'
import { localizeError } from '../../i18n/errors'

export function TagsPage() {
  const t = useT()
  const toast = useToast()
  const { token } = useAuth()
  const { activeLedgerId: selected, ledgers } = useLedgers()
  const owners = ledgers.filter(book => book.role === 'owner')
  const activeLedgerId = (owners.find(book => book.ledger_id === selected) ?? owners[0])?.ledger_id
  const { retryOnConflict, isWriteConflict } = useLedgerWrite()

  const [rows, setRows] = usePageCache<WorkspaceTag[]>('tags:rows', [])
  const [form, setForm] = useState<TagForm>(tagDefaults())
  const [draft,setDraft] = useState<TagCommand | null>(null)
  const [impact,setImpact] = useState<TagImpact | null>(null)
  const [busy,setBusy] = useState(false)
  const [failed,setFailed] = useState(false)
  const name = (id:string) => rows.find(row => row.id === id)?.name ?? '—'

  const notifyError = useCallback(
    (err: unknown) => toast.error(localizeError(err, t), t('notice.error')),
    [toast, t]
  )
  const notifySuccess = useCallback(
    (msg: string) => toast.success(msg, t('notice.success')),
    [toast, t]
  )

  const refresh = useCallback(async () => {
    try {
      const all: WorkspaceTag[] = []
      for (;;) {
        const next = await fetchWorkspaceTags(token, {limit: 500, offset: all.length})
        all.push(...next)
        if (next.length < 500) break
      }
      setRows(all)
    } catch (err) {
      notifyError(err)
    }
  }, [token, notifyError])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useSyncRefresh(() => {
    void refresh()
  })

  const tagStatsById = useMemo(() => {
    const out: Record<string, { count: number; expense: number; income: number }> = {}
    for (const tag of rows) {
      if (!tag.id) continue
      out[tag.id] = {
        count: tag.tx_count ?? 0,
        expense: tag.expense_total ?? 0,
        income: tag.income_total ?? 0,
      }
    }
    return out
  }, [rows])

  const onSave = async (): Promise<boolean> => {
    if (!activeLedgerId) {
      toast.error(t('shell.selectLedgerFirst'), t('notice.error'))
      return false
    }
    try {
      const payload = { name: form.name.trim(), color: form.color || null }
      await retryOnConflict(activeLedgerId, (base) =>
        form.editingId
          ? updateTag(token, activeLedgerId, form.editingId, base, payload)
          : createTag(token, activeLedgerId, base, payload)
      )
      setForm(tagDefaults())
      await refresh()
      notifySuccess(form.editingId ? t('notice.tagUpdated') : t('notice.tagCreated'))
      return true
    } catch (err) {
      if (isWriteConflict(err)) await refresh()
      notifyError(err)
      return false
    }
  }

  const start = (command: TagCommand | null) => {
    setImpact(null)
    setFailed(false)
    setDraft(command)
  }

  const submit = async (command: TagCommand) => {
    if (busy) return
    setBusy(true)
    try {
      const result = await submitTagCommand(token,command)
      if (command.operation_id) {
        start(null)
        await refresh()
      } else {
        setDraft({ ...command, preview: result.preview, operation_id: newOperationId() })
        setImpact(result)
      }
    } catch (err) {
      setFailed(true)
      notifyError(err)
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  const eligible = rows.filter(row => !row.tx_count && !row.rule_count)
  const label = draft?.action === 'delete' ? t('common.delete') : t(`tags.${draft?.action ?? 'more'}`)

  return (
    <>
      <TagsPanel
        form={form}
        rows={rows}
        canManage={!!activeLedgerId}
        busy={busy}
        onPin={row => void submit({action:'pin',ids:[row.id],pinned:!row.pinned,operation_id:newOperationId()})}
        onMerge={row => start({action:'merge',ids:[row.id]})}
        onClean={items => start({action:'clean',ids:items.map(row=>row.id)})}
        onOrder={ids => start({action:'order',ids})}
        statsById={tagStatsById}
        onFormChange={setForm}
        onCreate={() => setForm(tagDefaults())}
        onSave={onSave}
        onReset={() => setForm(tagDefaults())}
        onEdit={(row) => {
          setForm({
            editingId: row.id,
            editingOwnerUserId: row.created_by_user_id || '',
            name: row.name,
            color: row.color || '#F59E0B',
          })
        }}
        onDelete={row => start({action:'delete',ids:[row.id]})}
        onClickTag={(row) =>
          dispatchOpenDetailTag(row as WorkspaceTag, { defaultScope: 'all' })
        }
      />
      {draft && <Dialog open onOpenChange={open => {if(!busy && !open) start(null)}}>
        <DialogContent>
          <DialogHeader><DialogTitle>{label}</DialogTitle></DialogHeader>
          <div className="-mx-1 max-h-[55vh] min-w-0 space-y-3 overflow-y-auto p-1">
            {draft.action === 'clean' && !impact ? eligible.map(row => (
              <Label key={row.id} className="flex cursor-pointer items-center gap-3 rounded-md p-2 hover:bg-muted">
                <Checkbox
                  checked={draft.ids.includes(row.id)}
                  disabled={busy}
                  onChange={event => start({
                    ...draft,
                    ids: event.target.checked
                      ? [...draft.ids, row.id]
                      : draft.ids.filter(id => id !== row.id),
                  })}
                />
                <span className="break-all">{row.name}</span>
              </Label>
            )) : <p className="break-words">{draft.ids.map(name).join(' · ')} {draft.target && ' → ' + name(draft.target)}</p>}
            {draft.action === 'merge' && !impact && (
              <Select
                disabled={busy}
                value={draft.target ?? ''}
                onValueChange={target => start({ ...draft, target })}
              >
                <SelectTrigger aria-label={t('tags.target')} className="[&>span]:truncate">
                  <SelectValue placeholder={t('tags.target')} />
                </SelectTrigger>
                <SelectContent className="max-w-[var(--radix-select-trigger-width)]">
                  {rows.filter(row => !draft.ids.includes(row.id)).map(row => (
                    <SelectItem key={row.id} value={row.id} className="break-all">{row.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            {impact && draft.action !== 'order' && <>
              {draft.action==='delete' && <p className="text-destructive">{t('tags.unlink')}</p>}
              <p>{impact.transactions} {t('tags.count.unit')} · {t('tags.rules')} {impact.schedules.length} · {t('tags.dupes')} {impact.duplicates}</p>
              {impact.ledgers.map(book=><p key={book.id}>{book.name} · {book.count} {t('tags.count.unit')}</p>)}
              {impact.schedules.map(rule=><p key={rule.id}>{rule.name || t('tags.rules')} · {rule.status}</p>)}
            </>}
            {failed && <p role="alert">{t('tags.retry')}</p>}
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={()=>start(null)}>{t('confirm.cancel')}</Button>
            {failed && impact && <Button variant="outline" disabled={busy}
              onClick={()=>start({action:draft.action,ids:draft.ids,target:draft.target})}>{t('tags.preview')}</Button>}
            <Button disabled={busy || !draft.ids.length || (draft.action==='merge' && !draft.target)}
              onClick={()=>void submit(draft)}>{impact ? label : t('tags.preview')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>}
    </>
  )
}
