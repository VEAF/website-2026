import { describe, expect, it } from 'vitest'

// A table made with its own header would have neither the sort nor the filters: `TableHead` gives them to every column.
// A table without a header (label and value, a list of bars) needs none.
const FILES = import.meta.glob<string>('/src/**/*.vue', { query: '?raw', import: 'default', eager: true })

describe('the tables of the site', () => {
  it('take their header from TableHead', () => {
    const own = Object.keys(FILES).filter((file) => FILES[file]!.includes('<thead') && !file.endsWith('/ui/TableHead.vue'))
    expect(Object.keys(FILES).length).toBeGreaterThan(50)
    expect(own).toEqual([])
  })
})
