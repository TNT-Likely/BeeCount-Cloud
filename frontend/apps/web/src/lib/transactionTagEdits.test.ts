import { describe, expect, it } from 'vitest'
import { editTagFields, transactionTagFields } from './transactionTags'

const library = [{id:'1',name:'出差'},{id:'2',name:'地铁'},{id:'3',name:'餐饮'}]

describe('tag edits with an explicit base', () => {
  it('sends no patch when only the transaction note changes', () => {
    expect(transactionTagFields(['出差'],library,['出差'],['1'])).toEqual({})
  })

  it('does not clear a concurrent addition when the editor opened without tags', () => {
    const form = editTagFields({ tags: null, tag_ids: [], tags_list: [] })
    expect(transactionTagFields(form.tags, library, form.originalTags, [])).toEqual({})
  })

  it.each([
    [['出差','地铁','餐饮'], 'append'],
    [['地铁'], 'remove'],
    [['地铁','餐饮'], 'replace'],
    [[], 'clear'],
  ] as const)('preserves the original keys for %s', (next, op) => {
    const patch = transactionTagFields([...next], library, ['出差','地铁'],['1','2'])
    expect(patch.tag_edit).toEqual({op,base:['1','2']})
    expect(patch.tag_ids).toHaveLength(next.length)
  })
})
