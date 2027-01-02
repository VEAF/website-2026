/** The most that is read, so that a wrong answer cannot ask for ever. */
const ROWS_MAX = 5000

/**
 * A list its address gives page by page, read whole, for a table that sorts and filters in the browser.
 * `ask` gives the rows from an offset, and whether there are more after them.
 */
export async function readAll<Row>(ask: (offset: number) => Promise<{ rows: Row[]; more: boolean }>): Promise<Row[]> {
  const rows: Row[] = []
  for (let offset = 0; offset < ROWS_MAX; offset = rows.length) {
    const page = await ask(offset)
    rows.push(...page.rows)
    if (!page.more || !page.rows.length) break
  }
  return rows
}
