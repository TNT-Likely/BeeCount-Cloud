import { describe, expect, it } from 'vitest'
import { storyDocument } from './document'
import template from './player.html?raw'

const story = {
  schema: 1, source: 'web', year: 2024, entries: 1,
  days: [1, ...Array(365).fill(0)], categories: [{ name: '</script><img src=x>🍵' }],
} as const

describe('annual story document', () => {
  it('isolates UTF-8 data and keeps the offline policy intact', () => {
    const html = storyDocument(template, story, 2024)
    expect(html).not.toContain(story.categories[0].name)
    expect(html).not.toMatch(/@(YEAR|DATA|LABEL)@/)
    expect(html).toContain("connect-src 'none'")
    const data = html.match(/id="story">([^<]+)/)![1]
    const bytes = Uint8Array.from(atob(data), x => x.charCodeAt(0))
    expect(JSON.parse(new TextDecoder().decode(bytes))).toEqual(story)
  })
  it('rejects a different year, empty payload or unrecognized template', () => {
    expect(() => storyDocument(template, story, 2025)).toThrow()
    expect(() => storyDocument(template, { ...story, entries: 0 }, 2024)).toThrow()
    expect(() => storyDocument('', story, 2024)).toThrow()
  })
})

it('pins the data-free template from BeeCount-Year', async () => {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(template))
  expect(Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, '0')).join(''))
    .toBe('1d4e6b837a070f8b405a847f48bebbdae4a9b217c55c92d9c64cf4e0c5ac3440')
})
