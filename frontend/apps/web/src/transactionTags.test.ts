import { describe, expect, it } from 'vitest'
import { editTagFields, transactionTagFields } from './lib/transactionTags'

describe('transaction tags in list and global editors', () => {
  const owner = [{ id: 'owner-1', name: '午餐' }, { id: 'owner-2', name: '通勤' }]

  it('does not replace unchanged links when the dictionary is stale or incomplete', () => {
    const form = editTagFields({ tags: '通勤', tags_list: [], tag_ids: ['owner-2'] })
    expect(transactionTagFields(form.tags, [], form.originalTags)).toEqual({})
    expect(transactionTagFields([], owner, form.originalTags)).toEqual({ tags: [], tag_ids: [] })
  })

  it('uses the selected ledger dictionary for new, changed and legacy tags', () => {
    const legacy = editTagFields({ tags: null, tags_list: ['通勤'] })
    expect(transactionTagFields(legacy.tags, owner, legacy.originalTags)).toEqual({
      tags: ['通勤'], tag_ids: ['owner-2'],
    })
    expect(transactionTagFields([' 午餐 ', '通勤'], owner, ['通勤'])).toEqual({
      tags: ['午餐', '通勤'], tag_ids: ['owner-1', 'owner-2'],
    })
  })

  it('does not guess ambiguous IDs or silently send a subset of the tags', () => {
    const ambiguous = [...owner, { id: 'other', name: '通勤' }]
    expect(transactionTagFields(['通勤'], ambiguous)).toEqual({ tags: ['通勤'] })
    expect(transactionTagFields(['通勤', '旧标签'], owner)).toEqual({ tags: ['通勤', '旧标签'] })
  })
})
