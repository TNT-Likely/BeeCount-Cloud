import type { ReadTag, ReadTransaction, TxPayload } from '@beecount/api-client'

export function editTagFields(tx: Pick<ReadTransaction, 'tags' | 'tags_list' | 'tag_ids'>) {
  const names = tx.tags_list?.length ? tx.tags_list : (tx.tags || '').split(',')
  const tags = names.map(name => name.trim()).filter(Boolean)
  // 已关联的标签不因字典分页、同名或其他设备改名而在编辑备注时被重新绑定。
  return { tags, originalTags: tx.tag_ids?.length || !tags.length ? [...tags] : undefined }
}

export function transactionTagFields(
  names: string[],
  dictionary: Pick<ReadTag, 'id' | 'name'>[],
  originalTags?: string[],
  base?: string[],
): Pick<TxPayload, 'tags' | 'tag_ids' | 'tag_edit'> {
  const tags = Array.from(new Set(names.map(name => name.trim()).filter(Boolean)))
  if (originalTags && tags.length === originalTags.length &&
      tags.every((name, i) => name === originalTags[i])) return {}
  if (!tags.length) return { tags: [], tag_ids: [], ...(base ? {tag_edit:{op:'clear', base}} : {}) }

  const ids = new Map<string, string | undefined>()
  for (const row of dictionary) {
    const name = row.name.trim()
    if (!ids.has(name)) ids.set(name, row.id)
    else if (ids.get(name) !== row.id) ids.set(name, undefined)
  }
  const matched = tags.map(name => ids.get(name))
  // 不猜测同名 ID，也不提交会导致其余标签丢失的部分 ID 列表。
  if (matched.every((id): id is string => !!id)) {
    const op = base?.every(id => matched.includes(id)) ? 'append'
      : matched.every(id => base?.includes(id)) ? 'remove' : 'replace'
    return { tags, tag_ids: matched, ...(base ? {tag_edit:{op, base}} : {}) }
  }
  return { tags }
}
