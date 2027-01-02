import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { Checkbox, Label, LocaleProvider } from '@beecount/ui'
import { TagsPanel, tagDefaults } from '@beecount/web-features'
import { dictionaries } from './i18n'

function cards(canManage = true, busy = false) {
  const noop = () => {}
  return renderToStaticMarkup(
    <LocaleProvider dictionaries={dictionaries}>
      <TagsPanel
        form={tagDefaults()}
        rows={[
          { id: '1', name: 'Coffee', color: '#127766', last_change_id: 1 },
          { id: '2', name: 'Travel', color: '#feefdc', last_change_id: 2, pinned: true, rule_count: 1 },
        ]}
        statsById={{
          '1': { count: 0, expense: 0, income: 0 },
          '2': { count: 3, expense: 1256.6, income: 25 },
        }}
        canManage={canManage}
        busy={busy}
        onPin={noop}
        onClean={noop}
        onClickTag={noop}
        onEdit={noop}
        onFormChange={noop}
        onSave={() => true}
        onReset={noop}
      />
    </LocaleProvider>
  )
}

describe('tag cards', () => {
  it('puts pins first, includes both amounts and shows rule counts only for linked tags', () => {
    const html = cards()
    expect(html).toContain('title="Travel"')
    expect(html).toContain('title="Coffee"')
    expect(html.indexOf('title="Travel"')).toBeLessThan(html.indexOf('title="Coffee"'))
    expect(html).toContain('− 1,256.60')
    expect(html).toContain('+ 25.00')
    expect(html).toContain(`${dictionaries.en['tags.rules']} 1`)
    expect(html).not.toContain(`${dictionaries.en['tags.rules']} 0`)
    expect(html).toContain('aria-pressed="true"')
    expect(html).toContain('aria-pressed="false"')
    expect(html.match(/role="combobox"/g)).toHaveLength(2)
    expect(html.match(/aria-haspopup="menu"/g)).toHaveLength(2)
    expect(html).not.toContain('<details')
  })

  it('retains detail access without write controls in read-only mode', () => {
    const html = cards(false)
    expect(html).toContain('title="Travel"')
    expect(html).not.toContain('aria-pressed')
    expect(html).not.toContain('aria-haspopup="menu"')
  })

  it('keeps actions in place and disables them while a write is pending', () => {
    const html = cards(true, true)
    const actions = html.match(/<button[^>]+(?:aria-pressed|aria-haspopup="menu")[^>]*>/g) ?? []
    expect(actions).toHaveLength(4)
    for (const action of actions) expect(action).toContain('disabled')
  })

  it('keeps the shared checkbox label, checked state and disabled semantics', () => {
    const html = renderToStaticMarkup(<Label><Checkbox checked disabled />Coffee</Label>)
    expect(html).toContain('type="checkbox"')
    expect(html).toContain('checked=""')
    expect(html).toContain('disabled=""')
    expect(html).toContain('Coffee</label>')
  })
})
