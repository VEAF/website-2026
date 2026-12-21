// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { renderMarkdown } from '@/composables/useMarkdown'

const UUID = '9b83170f-908c-4225-86d5-31c3102f90e1'
const PDF = `/api/files/${UUID}.pdf`

function render(source: string): HTMLElement {
  const root = document.createElement('div')
  root.innerHTML = renderMarkdown(source)
  return root
}

describe('renderMarkdown — uploaded PDF', () => {
  it('shows a PDF link alone in its paragraph as a viewer, with a link to open it in a new tab', () => {
    // GIVEN
    const source = `Le dossier :\n\n[Dossier de théâtre.pdf](${PDF})\n\nSuite.`

    // WHEN
    const root = render(source)

    // THEN
    const frame = root.querySelector('iframe')!
    expect(frame.getAttribute('src')).toBe(PDF)
    expect(frame.getAttribute('title')).toBe('Dossier de théâtre.pdf')
    expect(frame.className).toContain('w-full')
    const open = root.querySelector('.pdf-embed a')!
    expect(open.getAttribute('href')).toBe(PDF)
    expect(open.getAttribute('target')).toBe('_blank')
    expect(open.getAttribute('rel')).toBe('noopener')
    expect(open.textContent).toBe('Ouvrir dans un nouvel onglet')
    // the viewer took the paragraph's place; the text around it stays
    expect(root.querySelectorAll('p')).toHaveLength(2)
    expect(root.textContent).toContain('Le dossier :')
    expect(root.textContent).toContain('Suite.')
  })

  it('keeps a PDF link inside a sentence and puts the viewer after it', () => {
    // GIVEN
    const source = `Lisez [le dossier](${PDF}) avant le briefing.`

    // WHEN
    const root = render(source)

    // THEN
    const paragraph = root.querySelector('p')!
    expect(paragraph.textContent).toBe('Lisez le dossier avant le briefing.')
    expect(paragraph.nextElementSibling?.classList).toContain('pdf-embed')
    expect(root.querySelector('iframe')?.getAttribute('src')).toBe(PDF)
  })

  it('keeps the order of two PDFs of one sentence', () => {
    // GIVEN
    const other = '11111111-2222-3333-4444-555555555555'
    const source = `[bleu](${PDF}) et [rouge](/api/files/${other}.pdf)`

    // WHEN
    const root = render(source)

    // THEN
    expect([...root.querySelectorAll('iframe')].map((f) => f.getAttribute('title'))).toEqual(['bleu', 'rouge'])
  })

  it('puts the viewer inside a list item, so the list stays a list', () => {
    // GIVEN
    const source = `- [Dossier.pdf](${PDF})\n- Autre point`

    // WHEN
    const root = render(source)

    // THEN
    const items = root.querySelectorAll('ul > li')
    expect(items).toHaveLength(2)
    expect(items[0].querySelector('iframe')?.getAttribute('src')).toBe(PDF)
  })

  it('takes a file name with brackets, as the editor escapes them', () => {
    // GIVEN
    const source = `[Dossier \\[v2\\].pdf](${PDF})`

    // WHEN
    const root = render(source)

    // THEN
    expect(root.querySelector('iframe')?.getAttribute('title')).toBe('Dossier [v2].pdf')
  })

  it.each([
    ['an ordinary link', '[VEAF](https://www.veaf.org/)'],
    ['an image uploaded on the site', `[photo](/api/files/${UUID}.webp)`],
    ['a PDF on another site', '[doc](https://example.com/dossier.pdf)'],
    ['a PDF path that is not an upload', '[doc](/api/files/../secret.pdf)'],
  ])('leaves %s as it is', (_label, source) => {
    // WHEN
    const root = render(source)

    // THEN
    expect(root.querySelector('iframe')).toBeNull()
    expect(root.querySelectorAll('a')).toHaveLength(1)
  })

  it('still strips what DOMPurify strips', () => {
    // GIVEN
    const source = `<iframe src="https://evil.example/"></iframe><script>alert(1)</script>\n\n[d](${PDF})`

    // WHEN
    const root = render(source)

    // THEN
    expect(root.querySelector('script')).toBeNull()
    expect([...root.querySelectorAll('iframe')].map((f) => f.getAttribute('src'))).toEqual([PDF])
  })
})
