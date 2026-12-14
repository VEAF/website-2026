// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { AxiosError, AxiosHeaders } from 'axios'
import RadioView from '@/views/RadioView.vue'

vi.mock('@/api/radio', () => ({
  getRadioServers: vi.fn(),
  sendRadioMessage: vi.fn(),
  openLiveRadio: vi.fn(),
  getRadioAirbases: vi.fn(async () => []),
  getRadioChannels: vi.fn(async () => ({ server_name: 'x', theatre: null, seq: null, channels: [] })),
}))
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))
const auth = { user: { id: 1 } as object | null, canSendRadio: true, isAdmin: false }
vi.mock('@/stores/auth', () => ({ useAuthStore: () => auth }))
const route = { query: {} as Record<string, string> }
vi.mock('vue-router', () => ({ useRoute: () => route }))
import { getRadioServers, sendRadioMessage } from '@/api/radio'
import { useSharedLiveRadio } from '@/composables/useSharedLiveRadio'

const PRIVATE_1 = 'VEAF (www.veaf.org) [fr] - Privé 1'
const SERVERS = {
  servers: [{ name: PRIVATE_1, label: 'Privé 1', srs_port: 5102 }],
  voices: [
    { id: 'fr_FR-siwis-medium', label: 'Française, femme' },
    { id: 'en_GB-cori-medium', label: 'Anglaise (britannique), femme' },
  ],
}

function httpError(status: number, detail: string): AxiosError {
  const config = { headers: new AxiosHeaders() }
  return new AxiosError('failed', String(status), config, null, {
    status, statusText: '', headers: {}, config, data: { detail },
  })
}

async function page() {
  const wrapper = mount(RadioView, { global: { stubs: { AppBreadcrumb: true, RouterLink: { template: '<a><slot /></a>' } } } })
  await flushPromises()
  return wrapper
}

describe('RadioView', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    Object.assign(auth, { user: { id: 1 }, canSendRadio: true, isAdmin: false })
    route.query = {}
  })

  it('invites a visitor to sign up, without asking the backend', async () => {
    auth.user = null

    const wrapper = await page()

    expect(getRadioServers).not.toHaveBeenCalled()
    expect(wrapper.find('[data-test="radio-form"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="register"]').text()).toContain('Inscrivez-vous sur le site')
    // the private servers stay out of reach without joining the VEAF
    expect(wrapper.find('[data-test="join"]').text()).toContain('Rejoignez la VEAF')
  })

  it('offers the form for the servers the user may speak on only, and invites a guest to join', async () => {
    // GIVEN a guest: listens on the private server (hand-set role), speaks on the public one; another private left out
    const PUBLIC_1 = 'VEAF (www.veaf.org) [fr] - Public 1'
    vi.mocked(getRadioServers).mockResolvedValue({
      ...SERVERS,
      servers: [
        { name: PRIVATE_1, label: 'Privé 1', srs_port: 5102, private: true, transmit: false },
        { name: PUBLIC_1, label: 'Public 1', srs_port: 5002, private: false, transmit: true },
      ],
      join: 'join',
    })

    // WHEN
    const wrapper = await page()

    // THEN
    const options = wrapper.findAll('[data-test="radio-form"] option').map((o) => o.text())
    expect(options.some((o) => o.startsWith('Public 1'))).toBe(true)
    expect(options.some((o) => o.startsWith('Privé 1'))).toBe(false)
    expect(wrapper.find('[data-test="join"]').text()).toContain('Rejoignez la VEAF')
  })

  it("shows the backend's refusal when the user was banned after the page loaded", async () => {
    vi.mocked(getRadioServers).mockRejectedValue(httpError(403, "Vous n'avez pas accès à la radio."))

    const wrapper = await page()

    expect(wrapper.find('[data-test="unavailable"]').text()).toBe("Vous n'avez pas accès à la radio.")
  })

  it('hides the guard from a non-admin', async () => {
    vi.mocked(getRadioServers).mockResolvedValue(SERVERS)

    const wrapper = await page()

    expect(wrapper.find('[data-test="radio-form"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="guard"]').exists()).toBe(false)
  })

  it('lets an admin send on the guard too', async () => {
    auth.isAdmin = true
    vi.mocked(getRadioServers).mockResolvedValue(SERVERS)
    vi.mocked(sendRadioMessage).mockResolvedValue({ id: 1, gateway_id: 'abc', queued: 0 })
    const wrapper = await page()

    await wrapper.find('[data-test="frequency"] input').setValue('251')
    await wrapper.find('#radio-text').setValue('Bonjour')
    await wrapper.find('[data-test="guard-on"]').setValue(true)
    await wrapper.find('[data-test="guard-both"]').setValue(true)
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(sendRadioMessage).toHaveBeenCalledWith(expect.objectContaining({ guard: 'both' }))
  })

  it('hides the form and says why when the feature is not configured', async () => {
    vi.mocked(getRadioServers).mockRejectedValue(httpError(503, "L'envoi de messages radio n'est pas configuré sur ce site."))

    const wrapper = await page()

    expect(wrapper.find('[data-test="radio-form"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="unavailable"]').text()).toContain('pas configuré')
  })

  it('sends the server name, every frequency with its modulation, the coalition, the trimmed text and no empty voice', async () => {
    vi.mocked(getRadioServers).mockResolvedValue(SERVERS)
    vi.mocked(sendRadioMessage).mockResolvedValue({ id: 1, gateway_id: 'abc', queued: 2 })
    const wrapper = await page()

    await wrapper.find('[data-test="add-frequency"]').trigger('click')
    const rows = wrapper.findAll('[data-test="frequency"]')
    await rows[0].find('input').setValue('251')
    await rows[1].find('input').setValue('30.5')
    await rows[1].find('select').setValue('FM')
    await wrapper.find('#radio-coalition').setValue('2')
    await wrapper.find('#radio-text').setValue('  Piste 07 en service  ')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(sendRadioMessage).toHaveBeenCalledWith({
      server_name: PRIVATE_1, // the only server is picked for the user
      frequencies: [{ mhz: 251, modulation: 'AM' }, { mhz: 30.5, modulation: 'FM' }],
      coalition: 2,
      text: 'Piste 07 en service',
      voice: null,
      guard: null,
    })
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('2 message(s) avant lui'))
    expect((wrapper.find('#radio-text').element as HTMLTextAreaElement).value).toBe('')
  })

  it("shows the backend's clear message when the gateway refuses, and keeps the text", async () => {
    vi.mocked(getRadioServers).mockResolvedValue(SERVERS)
    vi.mocked(sendRadioMessage).mockRejectedValue(
      httpError(429, "La file d'attente de la radio est pleine sur ce serveur : réessayez dans un moment."),
    )
    const wrapper = await page()

    await wrapper.find('[data-test="frequency"] input').setValue('251')
    await wrapper.find('#radio-text').setValue('Bonjour')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('réessayez'))
    expect((wrapper.find('#radio-text').element as HTMLTextAreaElement).value).toBe('Bonjour')
  })

  it("offers the backend's voices after the default one, and sends the chosen voice", async () => {
    vi.mocked(getRadioServers).mockResolvedValue(SERVERS)
    vi.mocked(sendRadioMessage).mockResolvedValue({ id: 1, gateway_id: 'abc', queued: 0 })
    const wrapper = await page()

    const options = wrapper.findAll('#radio-voice option').map((o) => o.text())
    await wrapper.find('[data-test="frequency"] input').setValue('251')
    await wrapper.find('#radio-text').setValue('Hello')
    await wrapper.find('#radio-voice').setValue('en_GB-cori-medium')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(options).toEqual(['Voix par défaut (française)', 'Française, femme', 'Anglaise (britannique), femme'])
    expect(sendRadioMessage).toHaveBeenCalledWith(expect.objectContaining({ voice: 'en_GB-cori-medium' }))
  })

  it('cannot send without a frequency', async () => {
    vi.mocked(getRadioServers).mockResolvedValue(SERVERS)
    const wrapper = await page()

    await wrapper.find('#radio-text').setValue('Bonjour')

    expect(wrapper.find('[data-test="send"]').attributes('disabled')).toBeDefined()
  })

  describe('server picked by the address (?server=, from the servers page)', () => {
    const TWO = {
      ...SERVERS,
      servers: [
        { name: PRIVATE_1, label: 'Privé 1', srs_port: 5102 },
        { name: 'VEAF - Public', label: 'Public', srs_port: 5002 },
      ],
    }
    const picked = (wrapper: Awaited<ReturnType<typeof page>>) =>
      (wrapper.find('#radio-server').element as HTMLSelectElement).value

    it('selects the server named in the address', async () => {
      vi.mocked(getRadioServers).mockResolvedValue(TWO)
      route.query = { server: 'VEAF - Public' }

      expect(picked(await page())).toBe('VEAF - Public')
    })

    it('keeps the server the live radio listens to (coming from a campaign map), so it stays connected', async () => {
      vi.mocked(getRadioServers).mockResolvedValue(TWO)
      route.query = { server: PRIVATE_1 }
      const live = useSharedLiveRadio()
      live.server.value = 'VEAF - Public'
      try {
        expect(picked(await page())).toBe('VEAF - Public')
        expect(live.server.value).toBe('VEAF - Public')
      } finally {
        live.server.value = null
      }
    })

    it('ignores an unknown server without an error', async () => {
      vi.mocked(getRadioServers).mockResolvedValue(TWO)
      route.query = { server: 'Inconnu' }

      const wrapper = await page()

      expect(picked(wrapper)).toBe('')
      expect(toast.error).not.toHaveBeenCalled()
      expect(wrapper.find('[data-test="radio-form"]').exists()).toBe(true)
    })

    it('still picks the only server when the name is unknown', async () => {
      vi.mocked(getRadioServers).mockResolvedValue(SERVERS)
      route.query = { server: 'Inconnu' }

      expect(picked(await page())).toBe(PRIVATE_1)
    })
  })
})
