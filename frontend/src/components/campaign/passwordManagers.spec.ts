import { describe, expect, it } from 'vitest'

// Every form field of the campaign map tells the password managers to keep away. 1Password watches the fields of a
// page and, on this one, kept a core of the user's Firefox busy (2026-12-08): none of them is a login field.
// `data-1p-ignore` is 1Password's documented attribute; `autocomplete="off"` asks the others, and 1Password too on a
// page without a password field. Read from the sources, so a field added later, in any panel, cannot forget it.
const sources = {
  ...import.meta.glob('./**/*.vue', { query: '?raw', import: 'default', eager: true }),
  ...import.meta.glob('../../views/Campaign*.vue', { query: '?raw', import: 'default', eager: true }),
  // the radio tool's panel shows the radio settings and the text-to-speech form on the map
  ...import.meta.glob(['../radio/RadioTuning.vue', '../radio/RadioMessageForm.vue'], { query: '?raw', import: 'default', eager: true }),
} as Record<string, string>

const fields = Object.entries(sources).flatMap(([file, source]) => {
  const template = source.slice(source.indexOf('<template>'))
  return [...template.matchAll(/<(input|select|textarea)\b[^>]*>/g)].map((m) => ({ file, tag: m[0] }))
})

describe('the fields of the campaign map', () => {
  it('are found in the sources (the scan reads them)', () => {
    // GIVEN the campaign components WHEN they are read THEN the known fields are there: language, profile,
    // capabilities, coordinate format, speed, markpoint name
    expect(fields.length).toBeGreaterThanOrEqual(6)
    expect(fields.map((f) => f.file)).toContain('./LanguageSelect.vue')
  })

  it.each(fields.map((f) => [`${f.file}: ${f.tag.replace(/\s+/g, ' ').slice(0, 60)}…`, f.tag]))(
    'ask the password managers to ignore them — %s',
    (_, tag) => {
      expect(tag).toMatch(/\sdata-1p-ignore[\s>/]/)
      expect(tag).toMatch(/\sautocomplete="off"/)
    },
  )
})
