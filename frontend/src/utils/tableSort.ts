// A table's sort is one text, as the backend's `sort` parameter: a column, with a « - » before it for the reverse.

const collator = new Intl.Collator('fr', { numeric: true, sensitivity: 'base' })

function isEmpty(value: unknown): boolean {
  return value === null || value === undefined || value === ''
}

/** The sort after a click on a column: the first click takes the column's natural order, the next ones reverse it. */
export function nextSort(sort: string, column: string, descFirst = false): string {
  if (sort === column) return `-${column}`
  if (sort === `-${column}`) return column
  return descFirst ? `-${column}` : column
}

/** The rows in the order of `sort`; rows without a value come last both ways, and equal rows keep their order. */
export function sortRows<Row>(rows: readonly Row[], sort: string, values: Record<string, (row: Row) => unknown>): Row[] {
  const value = values[sort.replace(/^-/, '')]
  if (!value) return [...rows]
  const factor = sort.startsWith('-') ? -1 : 1
  return [...rows].sort((a, b) => {
    const x = value(a)
    const y = value(b)
    if (isEmpty(x) || isEmpty(y)) return Number(isEmpty(x)) - Number(isEmpty(y))
    if (typeof x === 'string' && typeof y === 'string') return collator.compare(x, y) * factor
    return (Number(x) - Number(y)) * factor
  })
}

function plain(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
}

/** Whether one of the texts holds what was typed, whatever the capitals and the accents. */
export function matchesSearch(search: string, ...texts: (string | null | undefined)[]): boolean {
  const wanted = plain(search.trim())
  return !wanted || texts.some((text) => !!text && plain(text).includes(wanted))
}
