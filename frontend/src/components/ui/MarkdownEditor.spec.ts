// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import MarkdownEditor from '@/components/ui/MarkdownEditor.vue'

vi.mock('@/api/files', () => ({ uploadFile: vi.fn() }))
const toast = { error: vi.fn(), success: vi.fn() }
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))
import { uploadFile, type FileUploadResult } from '@/api/files'

const UUID = '0f8c2b4e-1111-2222-3333-444455556666'

function uploaded(extension: string, mime: string): FileUploadResult {
  return {
    id: 1,
    uuid: UUID,
    type: 0,
    type_as_string: null,
    mime_type: mime,
    size: 1234,
    original_name: null,
    extension,
  }
}

function mountEditor(modelValue = '') {
  return mount(MarkdownEditor, { props: { modelValue } })
}

async function choosePdf(wrapper: ReturnType<typeof mountEditor>, file: File) {
  const input = wrapper.get('[data-testid="pdf-input"]')
  Object.defineProperty(input.element, 'files', { value: [file], configurable: true })
  await input.trigger('change')
  await flushPromises()
}

function pdf(name: string, size = 1000, type = 'application/pdf'): File {
  const file = new File(['%PDF-1.7'], name, { type })
  Object.defineProperty(file, 'size', { value: size })
  return file
}

describe('MarkdownEditor — PDF button', () => {
  beforeEach(() => {
    vi.mocked(uploadFile).mockReset()
    toast.error.mockReset()
    toast.success.mockReset()
  })

  it('offers a PDF button that opens a file picker for PDFs only', async () => {
    // GIVEN
    const wrapper = mountEditor()
    const input = wrapper.get('[data-testid="pdf-input"]')
    const click = vi.spyOn(input.element as HTMLInputElement, 'click')

    // WHEN
    await wrapper.get('button[title="PDF"]').trigger('click')

    // THEN
    expect(wrapper.get('button[title="PDF"] i').classes()).toContain('fa-file-pdf')
    expect(input.attributes('accept')).toBe('application/pdf')
    expect(click).toHaveBeenCalled()
  })

  it('uploads a PDF and inserts a link to it, not an image', async () => {
    // GIVEN
    vi.mocked(uploadFile).mockResolvedValue(uploaded('pdf', 'application/pdf'))
    const wrapper = mountEditor('Avant après')
    wrapper.get('textarea').element.setSelectionRange(6, 6)
    const file = pdf('Dossier théâtre.pdf')

    // WHEN
    await choosePdf(wrapper, file)

    // THEN: the link goes in at the cursor
    expect(uploadFile).toHaveBeenCalledWith(file)
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([
      `Avant [Dossier théâtre.pdf](/api/files/${UUID}.pdf)\naprès`,
    ])
    expect(toast.success).toHaveBeenCalledWith('PDF uploadé')
  })

  it('links to .pdf even when the file name has no extension', async () => {
    // GIVEN: the backend takes the extension from the name, so it stores "bin"
    vi.mocked(uploadFile).mockResolvedValue(uploaded('bin', 'application/pdf'))
    const wrapper = mountEditor()

    // WHEN
    await choosePdf(wrapper, pdf('dossier'))

    // THEN
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([`[dossier](/api/files/${UUID}.pdf)\n`])
  })

  it('escapes the brackets of a file name in the link text', async () => {
    // GIVEN
    vi.mocked(uploadFile).mockResolvedValue(uploaded('pdf', 'application/pdf'))
    const wrapper = mountEditor()

    // WHEN
    await choosePdf(wrapper, pdf('Dossier [v2].pdf'))

    // THEN
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([
      `[Dossier \\[v2\\].pdf](/api/files/${UUID}.pdf)\n`,
    ])
  })

  it('refuses a file that is not a PDF', async () => {
    // GIVEN
    const wrapper = mountEditor()

    // WHEN
    await choosePdf(wrapper, pdf('photo.png', 1000, 'image/png'))

    // THEN
    expect(toast.error).toHaveBeenCalledWith('Format accepté : PDF')
    expect(uploadFile).not.toHaveBeenCalled()
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  it('refuses a PDF over 20 MB', async () => {
    // GIVEN
    const wrapper = mountEditor()

    // WHEN
    await choosePdf(wrapper, pdf('gros.pdf', 20 * 1024 * 1024 + 1))

    // THEN
    expect(toast.error).toHaveBeenCalledWith('La taille du fichier ne doit pas dépasser 20 Mo')
    expect(uploadFile).not.toHaveBeenCalled()
  })

  it('shows the error and inserts nothing when the upload fails', async () => {
    // GIVEN
    const failure = new Error('Format non supporté')
    vi.mocked(uploadFile).mockRejectedValue(failure)
    const wrapper = mountEditor()

    // WHEN
    await choosePdf(wrapper, pdf('dossier.pdf'))

    // THEN
    expect(toast.error).toHaveBeenCalledWith(failure)
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  it('takes a PDF dropped on the text area', async () => {
    // GIVEN
    vi.mocked(uploadFile).mockResolvedValue(uploaded('pdf', 'application/pdf'))
    const wrapper = mountEditor()
    const file = pdf('dossier.pdf')

    // WHEN
    await wrapper.get('textarea').element.parentElement!.dispatchEvent(
      Object.assign(new Event('drop', { cancelable: true }), { dataTransfer: { files: [file] } }),
    )
    await flushPromises()

    // THEN
    expect(uploadFile).toHaveBeenCalledWith(file)
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([`[dossier.pdf](/api/files/${UUID}.pdf)\n`])
  })
})
