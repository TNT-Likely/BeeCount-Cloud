import type { AnnualStory } from '@beecount/api-client'

// Only a validated year and a Base64 payload enter the trusted, CSP-pinned HTML.
export function storyDocument(template: string, story: AnnualStory, year: number): string {
  if (story.schema !== 1 || story.source !== 'web' || story.year !== year ||
      !Number.isInteger(year) || !story.entries || ![365, 366].includes(story.days?.length) ||
      story.days.reduce((total, n) => total + n, 0) !== story.entries ||
      !template.includes('id="story">@DATA@</script>')) {
    throw new Error('Invalid annual story')
  }
  const bytes = new TextEncoder().encode(JSON.stringify(story))
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return template.split('@YEAR@').join(String(year))
    .split('@LABEL@').join('Cloud').replace('@DATA@', btoa(binary))
}
