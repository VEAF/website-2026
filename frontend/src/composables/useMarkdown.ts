import { marked } from 'marked'
import DOMPurify from 'dompurify'

marked.setOptions({
  breaks: true,
  gfm: true,
})

// A PDF uploaded through the editor: `/api/files/<uuid>.pdf`, nothing else.
const UPLOADED_PDF = /^\/api\/files\/[0-9a-f-]{36}\.pdf$/

export function renderMarkdown(source: string): string {
  const html = marked.parse(source, { async: false }) as string
  const fragment = DOMPurify.sanitize(html, { RETURN_DOM_FRAGMENT: true })
  // no DOM to work on: the plain sanitized HTML, the PDFs left as links
  if (!fragment) return DOMPurify.sanitize(html)
  embedPdfLinks(fragment)
  const container = document.createElement('div')
  container.append(fragment)
  return container.innerHTML
}

// Shows each uploaded PDF inside the page, with a link that opens it in a new tab under it.
// Runs on DOMPurify's output, which has no iframe: this one is built here, from a source the pattern above checked.
function embedPdfLinks(fragment: DocumentFragment) {
  const links = [...fragment.querySelectorAll<HTMLAnchorElement>('a[href]')].filter((a) =>
    UPLOADED_PDF.test(a.getAttribute('href') ?? ''),
  )

  // the last viewer put after each block, so that two PDFs of one sentence keep their order
  const lastAfter = new Map<Element, Element>()
  for (const link of links) {
    const embed = pdfEmbed(link.getAttribute('href')!, link.textContent ?? '')
    const block = link.closest('p, li')
    if (!block) {
      link.replaceWith(embed)
    } else if (block.tagName === 'LI') {
      // a list keeps its items: the viewer goes inside the item, under its text
      block.append(embed)
    } else if (block.textContent?.trim() === link.textContent?.trim()) {
      // the link stands alone in its paragraph: the viewer takes its place
      block.replaceWith(embed)
    } else {
      // the link sits in a sentence: the sentence stays, the viewer comes after it
      ;(lastAfter.get(block) ?? block).after(embed)
      lastAfter.set(block, embed)
    }
  }
}

function pdfEmbed(href: string, name: string): HTMLElement {
  const wrapper = document.createElement('div')
  wrapper.className = 'pdf-embed not-prose my-4'

  const frame = document.createElement('iframe')
  frame.src = href
  frame.title = name
  frame.loading = 'lazy'
  frame.className = 'w-full h-[80vh] min-h-[500px] border border-gray-300 rounded-sm'
  wrapper.append(frame)

  const open = document.createElement('a')
  open.href = href
  open.target = '_blank'
  open.rel = 'noopener'
  open.className = 'inline-block mt-1 text-sm text-veaf-600 hover:underline'
  const icon = document.createElement('i')
  icon.className = 'fa-solid fa-up-right-from-square mr-1'
  open.append(icon, 'Ouvrir dans un nouvel onglet')
  wrapper.append(open)

  return wrapper
}
