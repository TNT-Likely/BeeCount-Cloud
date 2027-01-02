import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import ts from 'typescript'
import { expect, it } from 'vitest'

import legacy from './legacyNativeControls.json'

const controls = new Set([
  'button', 'input', 'select', 'option', 'optgroup', 'datalist', 'textarea',
  'label', 'details', 'summary', 'dialog',
])
const dialogs = new Set(['alert', 'confirm', 'prompt'])

function nativeControls(file: string, source: string) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest)
  const found: { line: number; id: string }[] = []
  function record(kind: string, node: ts.Node) {
    // One exception per occurrence. Moving a line or reindenting a control is harmless.
    const markup = node.getText(tree).replace(/\s+/g, ' ')
    const hash = createHash('sha256').update(markup).digest('hex').slice(0, 12)
    const { line } = tree.getLineAndCharacterOfPosition(node.getStart(tree))
    found.push({ line: line + 1, id: `${kind}:${hash}` })
  }
  function visit(node: ts.Node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const name = node.tagName.getText(tree)
      if (controls.has(name)) record(name, node)
    }
    if (ts.isCallExpression(node)) {
      const call = node.expression
      const member = ts.isPropertyAccessExpression(call)
      const name = member ? call.name.text : call.getText(tree)
      const owner = member ? call.expression.getText(tree) : ''
      if (dialogs.has(name) && ['', 'window', 'globalThis', 'self'].includes(owner)) {
        record(name, node)
      }
      const first = node.arguments[0]
      if (name === 'createElement' && first && ts.isStringLiteralLike(first) && controls.has(first.text)) {
        record(first.text, node)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return found
}

const root = resolve(process.cwd(), '../..')
function* sources(dir: string): Generator<string> {
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`
    if (entry.isDirectory()) yield* sources(path)
    else if (/\.[jt]sx?$/.test(path) && !/\.(test|spec|d)\.[jt]sx?$/.test(path)) yield path
  }
}

it('recognizes native controls in JSX and direct calls without matching comments or shared components', () => {
  const sample = `
    // <button> window.prompt('ignored')
    const view = <><Button /><Select /><div title="<input>" /><input
      type="checkbox" /><details><summary>More</summary></details></>
    React.createElement('select')
    window.confirm('remove')
    alert('failure')
    dialog.confirm()
  `
  expect(nativeControls('view.tsx', sample).map(item => item.id.split(':')[0]))
    .toEqual(['input', 'details', 'summary', 'select', 'confirm', 'alert'])
})

it('keeps browser controls out of Web pages and shared features', () => {
  const remaining = new Map(Object.entries(legacy).map(([path, ids]) => [path, [...ids]]))
  const errors: string[] = []
  for (const dir of ['apps/web/src', 'packages/web-features/src']) {
    for (const path of sources(dir)) {
      const allowed = remaining.get(path) ?? []
      for (const { id, line } of nativeControls(path, readFileSync(join(root, path), 'utf8'))) {
        const i = allowed.indexOf(id)
        if (i < 0) errors.push(`${path}:${line} · ${id.split(':')[0]} → @beecount/ui`)
        else allowed.splice(i, 1)
      }
    }
  }
  for (const [path, ids] of remaining) {
    if (ids.length) errors.push(`Remove migrated controls from legacyNativeControls.json · ${path} · ${ids.join(', ')}`)
  }
  expect(errors).toEqual([])
})
