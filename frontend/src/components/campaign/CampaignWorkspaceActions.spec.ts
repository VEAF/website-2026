// @vitest-environment happy-dom
// A website user's actions in the mission (VMCT FEAT-CAMPAIGN-SITAC-GAME-MASTER): the menu of a right click on the map
// and the « Campagne » panel, per campaign role, and the notice of each answer.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { campaignRoutes } from '@/router/campaignRoutes'
import CampaignWorkspace from '@/components/campaign/CampaignWorkspace.vue'
import { useCampaignControl } from '@/composables/useCampaignControl'
import { buildMapModel } from '@/utils/campaign'
import type { CampaignData, CampaignSitac, LatLon } from '@/types/campaign'
import realFull from '@/utils/fixtures/northern-syria-full.json'

const auth = { canSendRadio: false, canListenRadio: false, user: null as { roles: string[] } | null }
vi.mock('@/stores/auth', () => ({ useAuthStore: () => auth }))
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))
const confirm = vi.fn(async () => true)
vi.mock('@/composables/useConfirm', () => ({ useConfirm: () => ({ confirm }) }))
const runCampaignAction = vi.fn()
vi.mock('@/api/campaign', () => ({
  runCampaignAction: (...args: unknown[]) => runCampaignAction(...args),
  getCampaignPoint: vi.fn(async () => ({ elevation: 0, latitude: 0, longitude: 0 })),
}))
const createMapNote = vi.fn()
const updateMapNote = vi.fn()
const deleteMapNote = vi.fn()
vi.mock('@/api/campaignControl', async (original) => ({
  ...(await original<typeof import('@/api/campaignControl')>()),
  getCampaignZones: vi.fn(async () => []),
  getContactCards: vi.fn(async () => []),
  getVeafFlights: vi.fn(async () => []),
  getMapNotes: vi.fn(async () => ({ notes: [], drawn: null })),
  createMapNote: (...args: unknown[]) => createMapNote(...args),
  updateMapNote: (...args: unknown[]) => updateMapNote(...args),
  deleteMapNote: (...args: unknown[]) => deleteMapNote(...args),
}))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} })

const VALIDATE = { button: { label: 'Valider', icon: 'fa-solid fa-check', tone: 'primary' } }
const DATA = realFull as unknown as CampaignData
const SHOP = {
  items: [
    {
      id: 'cap',
      title: 'CAP',
      price: 500,
      targets: [
        { name: 'Kutaisi', title: 'Kutaisi' },
        { name: 'Senaki', title: 'Senaki-Kolkhi' },
      ],
    },
  ],
  upgrades: [],
  upgrade_zones: [],
}
const MapStub = {
  name: 'CampaignMap',
  props: ['sitac', 'fullscreen', 'tool', 'rulerPoints', 'markpoints', 'coordFormat', 'unit', 'radioReady', 'speakers', 'closableMissions', 'closingMissions'],
  emits: ['cursor', 'mapClick', 'markpointClick', 'radioTarget', 'mapMenu', 'missionClick'],
  methods: { focus: vi.fn() },
  template: '<div class="map-stub" />',
}

/** The backend's `action_role` for the roles a spec gives; `PILOT` stands for a base pilot (a member, say). */
function actionRoleOf(roles: string[] | null): string | null {
  if (!roles) return null
  if (roles.includes('ROLE_CAMPAIGN_GAMEMASTER')) return 'game_master'
  if (roles.includes('ROLE_CAMPAIGN_CONTROLLER')) return 'controller'
  return roles.includes('PILOT') ? 'pilot' : null
}

async function mountWorkspace(roles: string[] | null, view = 'advanced', sitac: CampaignSitac = { ...(DATA.sitac as CampaignSitac), shop: SHOP }) {
  auth.user = roles ? { roles } : null
  const router = createRouter({ history: createMemoryHistory(), routes: campaignRoutes })
  await router.push(`/campaign/${encodeURIComponent(DATA.key)}/fullscreen`)
  const data = { ...DATA, view, sitac, action_role: actionRoleOf(roles) } as CampaignData
  const wrapper = mount(CampaignWorkspace, {
    props: { data, sitac, model: buildMapModel(sitac), fetchedAt: Date.now(), nextRefreshAt: Date.now() + 30_000, wide: true },
    global: { plugins: [router], stubs: { CampaignMap: MapStub, RadioTool: true } },
    attachTo: document.body,
  })
  await flushPromises()
  return wrapper
}
type Wrapper = Awaited<ReturnType<typeof mountWorkspace>>
const POINT: LatLon = [42.1, 41.7]
const SERVER = { theatre: 'Syria', player_side: 'red', live_only: true, zones: [] } as unknown as CampaignSitac
const NOTE = { id: 7, side: 'red', kind: 'attack', lat: 42.1, lon: 41.7, text: 'Hit the SA-6', author_nickname: 'Zip', updated_at: '' }
/** A server's live map, whose controller (or pilot) works for red. */
async function mountServer(roles: string[], controller: boolean, theatre: string | null = 'Syria') {
  useCampaignControl().bind({ key: 'server:X', started: 1, controller, advanced: true, side: 'red', theatre })
  const w = await mountWorkspace(roles, 'advanced', SERVER)
  await w.setProps({ side: 'red' })
  return w
}
async function rightClick(w: Wrapper) {
  w.findComponent({ name: 'CampaignMap' }).vm.$emit('mapMenu', POINT, { x: 100, y: 120 })
  await flushPromises()
}

describe('CampaignWorkspace actions', () => {
  let wrapper: Wrapper | null = null
  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    vi.clearAllMocks()
    confirm.mockImplementation(async () => true)
  })

  it('opens no menu and no campaign panel for a visitor', async () => {
    // GIVEN
    wrapper = await mountWorkspace(['ROLE_USER', 'ROLE_CAMPAIGN_MAP'], 'public')

    // WHEN
    await rightClick(wrapper)

    // THEN
    expect(wrapper.find('[data-testid="action-menu"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="rail-campaign"]').exists()).toBe(false)
  })

  it('lets a pilot pop a red smoke at the point, and tells him in the menu it was done', async () => {
    // GIVEN
    wrapper = await mountWorkspace(['ROLE_USER', 'PILOT'])
    runCampaignAction.mockResolvedValue({ key: DATA.key, id: '1', ok: true, message: 'Zip (site) : -smoke, color red' })

    // WHEN
    await rightClick(wrapper)
    expect(wrapper.find('[data-testid="action-group-fire"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="action-group-task"]').exists()).toBe(false)
    await wrapper.find('[data-testid="action-smoke.red"]').trigger('click')
    await flushPromises()

    // THEN
    expect(confirm).not.toHaveBeenCalled()
    expect(runCampaignAction).toHaveBeenCalledWith(DATA.key, { kind: 'marker', lat: 42.1, lon: 41.7, text: '-smoke, color red' })
    expect(wrapper.find('[data-testid="action-notice"]').text()).toContain('Zip (site) : -smoke, color red')
    expect(toast.success).not.toHaveBeenCalled()
    expect(wrapper.emitted('refresh')).toHaveLength(1)

    // AND the menu goes back to its commands for another one
    await wrapper.find('[data-testid="action-again"]').trigger('click')
    expect(wrapper.find('[data-testid="action-smoke.red"]').exists()).toBe(true)
  })

  it('offers the game master, under each profile, what that profile may do', async () => {
    wrapper = await mountWorkspace(['ROLE_CAMPAIGN_GAMEMASTER'], 'full')
    await rightClick(wrapper)
    const offered = () => ['smoke', 'fire', 'task'].filter((g) => wrapper!.find(`[data-testid="action-group-${g}"]`).exists())
    expect(offered()).toEqual(['smoke', 'fire', 'task'])
    for (const profile of ['advanced', 'controller'] as const) {
      await wrapper.setProps({ profile })
      expect(offered()).toEqual(['smoke'])
    }
    await wrapper.setProps({ profile: 'full' })
    expect(offered()).toEqual(['smoke', 'fire', 'task'])
  })

  it('says it is sending while the mission has not answered, and tells the answer in a toast once the menu is closed', async () => {
    // GIVEN a mission that takes its time
    wrapper = await mountWorkspace(['ROLE_USER', 'PILOT'])
    let answer: (a: unknown) => void = () => {}
    runCampaignAction.mockReturnValue(new Promise((resolve) => (answer = resolve)))

    // WHEN
    await rightClick(wrapper)
    await wrapper.find('[data-testid="action-smoke.red"]').trigger('click')
    await flushPromises()

    // THEN
    expect(wrapper.find('[data-testid="action-sending"]').text()).toContain('Envoi en cours…')
    expect(wrapper.find('[data-testid="action-smoke.red"]').exists()).toBe(false)

    // AND WHEN the menu is closed before the answer
    wrapper.findComponent({ name: 'ActionMenu' }).vm.$emit('close')
    await flushPromises()
    answer({ key: DATA.key, id: '1', ok: true, message: 'done' })
    await flushPromises()
    expect(toast.success).toHaveBeenCalledWith('done')
  })

  it('tells that the server must be restarted when its plugin is too old', async () => {
    wrapper = await mountWorkspace(['ROLE_USER', 'PILOT'])
    runCampaignAction.mockRejectedValue(
      Object.assign(new Error('409'), { isAxiosError: true, response: { status: 409, data: { detail: { reason: 'hook_outdated' } } } }),
    )
    await rightClick(wrapper)
    await wrapper.find('[data-testid="action-smoke.red"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="action-notice"]').text()).toContain('Ce serveur doit être relancé')
  })

  it("asks the game master to confirm a shelling, and sends nothing when he declines", async () => {
    // GIVEN
    wrapper = await mountWorkspace(['ROLE_USER', 'ROLE_CAMPAIGN_GAMEMASTER'], 'full')
    confirm.mockImplementation(async () => false)

    // WHEN
    await rightClick(wrapper)
    await wrapper.find('[data-testid="action-shell"]').trigger('click')
    await flushPromises()

    // THEN
    expect(confirm).toHaveBeenCalledOnce()
    // a validation, not a red « Supprimer »
    expect(confirm).toHaveBeenCalledWith(expect.any(String), VALIDATE)
    expect(runCampaignAction).not.toHaveBeenCalled()
  })

  it("posts the game master's free task with its order", async () => {
    // GIVEN
    wrapper = await mountWorkspace(['ROLE_USER', 'ROLE_CAMPAIGN_GAMEMASTER'], 'full')
    runCampaignAction.mockResolvedValue({ key: DATA.key, id: '1', ok: true, message: 'Tâche n°3 postée' })

    // WHEN
    await rightClick(wrapper)
    await wrapper.find('[data-testid="action-task.free"]').trigger('click')
    await wrapper.find('#action-task-text').setValue('Escort the convoy')
    await wrapper.find('[data-testid="action-task-form"]').trigger('submit')
    await flushPromises()

    // THEN
    expect(runCampaignAction).toHaveBeenCalledWith(DATA.key, {
      kind: 'marker',
      lat: 42.1,
      lon: 41.7,
      text: '_task free, text Escort the convoy',
    })
  })

  it("tells why the mission refused", async () => {
    // GIVEN
    wrapper = await mountWorkspace(['ROLE_USER', 'PILOT'])
    runCampaignAction.mockResolvedValue({ key: DATA.key, id: '1', ok: false, reason: 'level', message: null })

    // WHEN
    await rightClick(wrapper)
    await wrapper.find('[data-testid="action-typed"]').setValue('-shell')
    await wrapper.find('[data-testid="action-typed-form"]').trigger('submit')
    await flushPromises()

    // THEN
    expect(wrapper.find('[data-testid="action-notice"]').text()).toContain('Refusé : votre rôle ne le permet pas')
    expect(wrapper.emitted('refresh')).toBeUndefined()
  })

  it('tells a refusal of the bot by its reason', async () => {
    // GIVEN
    wrapper = await mountWorkspace(['ROLE_USER', 'PILOT'])
    runCampaignAction.mockRejectedValue(
      Object.assign(new Error('429'), { isAxiosError: true, response: { status: 429, data: { detail: { reason: 'rate_limited' } } } }),
    )

    // WHEN
    await rightClick(wrapper)
    await wrapper.find('[data-testid="action-smoke.green"]').trigger('click')
    await flushPromises()

    // THEN
    expect(wrapper.find('[data-testid="action-notice"]').text()).toContain("Trop d'actions : attendez une minute")
  })

  it('lets a pilot buy a shop item from the campaign panel, after confirming its price', async () => {
    // GIVEN
    wrapper = await mountWorkspace(['ROLE_USER', 'PILOT'])
    runCampaignAction.mockResolvedValue({ key: DATA.key, id: '1', ok: true, message: 'Zip (site) : CAP' })

    // WHEN
    await wrapper.find('[data-testid="rail-campaign"]').trigger('click')
    await wrapper.find('[data-testid="shop-buy-cap"]').trigger('click')
    await flushPromises()

    // THEN the destination shown is the one sent, and the confirmation names it
    expect((wrapper.find('[data-testid="shop-item"] select').element as HTMLSelectElement).value).toBe('Kutaisi')
    expect(confirm).toHaveBeenCalledWith('CAP → Kutaisi pour 500 crédits : confirmer ?', VALIDATE)
    expect(runCampaignAction).toHaveBeenCalledWith(DATA.key, { kind: 'campaign', action: 'buy', item: 'cap', target: 'Kutaisi' })
    expect(toast.success).toHaveBeenCalledWith('Zip (site) : CAP')
  })

  it('sends the destination the user picked', async () => {
    // GIVEN
    wrapper = await mountWorkspace(['ROLE_USER', 'PILOT'])
    runCampaignAction.mockResolvedValue({ key: DATA.key, id: '1', ok: true })

    // WHEN
    await wrapper.find('[data-testid="rail-campaign"]').trigger('click')
    await wrapper.find('[data-testid="shop-item"] select').setValue('Senaki')
    await wrapper.find('[data-testid="shop-buy-cap"]').trigger('click')
    await flushPromises()

    // THEN
    expect(confirm).toHaveBeenCalledWith('CAP → Senaki-Kolkhi pour 500 crédits : confirmer ?', VALIDATE)
    expect(runCampaignAction).toHaveBeenCalledWith(DATA.key, { kind: 'campaign', action: 'buy', item: 'cap', target: 'Senaki' })
  })

  describe("on a server's map", () => {
    afterEach(() => useCampaignControl().bind(null))

    it('offers the notes in place of the tasks, and runs a command for the side worked for', async () => {
      wrapper = await mountServer(['ROLE_USER', 'ROLE_CAMPAIGN_GAMEMASTER'], true)
      runCampaignAction.mockResolvedValue({ key: 'x', id: '1', ok: true })
      await rightClick(wrapper)
      expect(wrapper.find('[data-testid="action-group-task"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="action-group-note"]').exists()).toBe(true)
      await wrapper.find('[data-testid="action-smoke.red"]').trigger('click')
      await flushPromises()
      expect(runCampaignAction).toHaveBeenCalledWith(DATA.key, expect.objectContaining({ side: 'red' }))
    })

    it('adds a note at the point, and tells whether the F10 map has it', async () => {
      wrapper = await mountServer(['ROLE_USER', 'ROLE_CAMPAIGN_CONTROLLER'], true)
      createMapNote.mockResolvedValue({ notes: [NOTE], drawn: false })
      await rightClick(wrapper)
      await wrapper.find('[data-testid="action-note.attack"]').trigger('click')
      await wrapper.find('#action-note-text').setValue(' Hit the SA-6 ')
      await wrapper.find('[data-testid="action-note-form"]').trigger('submit')
      await flushPromises()
      expect(createMapNote).toHaveBeenCalledWith({
        key: 'server:X', theatre: 'Syria', side: 'red', kind: 'attack', text: 'Hit the SA-6', lat: 42.1, lon: 41.7,
      })
      expect(runCampaignAction).not.toHaveBeenCalled()
      expect(wrapper.find('[data-testid="action-notice"]').text()).toContain('Note ajoutée sur le site.')
      expect(useCampaignControl().notes.value).toEqual([NOTE])
      // another point's menu starts afresh, not on this note's form
      await rightClick(wrapper)
      expect(wrapper.find('[data-testid="action-note-form"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="action-note.attack"]').exists()).toBe(true)
    })

    it('edits and deletes a note from its panel, opened by a click on the map', async () => {
      wrapper = await mountServer(['ROLE_USER', 'ROLE_CAMPAIGN_CONTROLLER'], true)
      useCampaignControl().notes.value = [NOTE] as never
      wrapper.findComponent({ name: 'CampaignMap' }).vm.$emit('noteClick', 7)
      await flushPromises()
      expect(wrapper.find('[data-testid="note-7"]').text()).toContain('Hit the SA-6')

      updateMapNote.mockResolvedValue({ notes: [{ ...NOTE, text: 'Wait' }], drawn: true })
      await wrapper.find('[data-testid="note-edit"]').trigger('click')
      await wrapper.find('[data-testid="note-text"]').setValue('Wait')
      await wrapper.find('[data-testid="note-7"] form').trigger('submit')
      await flushPromises()
      expect(updateMapNote).toHaveBeenCalledWith(7, expect.objectContaining({ text: 'Wait', kind: 'attack', side: 'red', lat: 42.1 }))
      expect(wrapper.find('[data-testid="note-7"]').text()).toContain('Wait')

      deleteMapNote.mockResolvedValue({ notes: [], drawn: true })
      await wrapper.find('[data-testid="note-delete"]').trigger('click')
      await flushPromises()
      expect(confirm).toHaveBeenCalledOnce()
      expect(deleteMapNote).toHaveBeenCalledWith(7, 'server:X')
      expect(wrapper.find('[data-testid="note-7"]').exists()).toBe(false)
    })

    it('says a note is not saved when the theatre is unknown, and keeps the text typed', async () => {
      // GIVEN a page opened while the bot gives the server no mission, hence no theatre
      wrapper = await mountServer(['ROLE_USER', 'ROLE_CAMPAIGN_CONTROLLER'], true, null)
      await rightClick(wrapper)
      await wrapper.find('[data-testid="action-note.attack"]').trigger('click')
      await wrapper.find('#action-note-text').setValue('Hit the SA-6')

      // WHEN
      await wrapper.find('[data-testid="action-note-form"]').trigger('submit')
      await flushPromises()

      // THEN nothing was sent, and the menu says so rather than « Note ajoutée »
      expect(createMapNote).not.toHaveBeenCalled()
      expect(wrapper.find('[data-testid="action-notice"]').text()).not.toContain('Note ajoutée')
      expect(wrapper.find('[data-testid="action-notice"]').text()).toContain('pas enregistrée')
      await wrapper.find('[data-testid="action-again"]').trigger('click')
      expect((wrapper.find('#action-note-text').element as HTMLTextAreaElement).value).toBe('Hit the SA-6')
    })

    it('says a change or a deletion is not saved when the theatre is unknown, and keeps the form', async () => {
      // GIVEN
      wrapper = await mountServer(['ROLE_USER', 'ROLE_CAMPAIGN_CONTROLLER'], true, null)
      useCampaignControl().notes.value = [NOTE] as never
      wrapper.findComponent({ name: 'CampaignMap' }).vm.$emit('noteClick', 7)
      await flushPromises()

      // WHEN
      await wrapper.find('[data-testid="note-edit"]').trigger('click')
      await wrapper.find('[data-testid="note-text"]').setValue('Wait')
      await wrapper.find('[data-testid="note-7"] form').trigger('submit')
      await flushPromises()

      // THEN
      expect(toast.warning).toHaveBeenCalledWith(expect.stringContaining('pas enregistrée'))
      expect((wrapper.find('[data-testid="note-text"]').element as HTMLTextAreaElement).value).toBe('Wait')
      await expect(useCampaignControl().removeMapNote(7)).rejects.toThrow()
    })

    it('does not call the map empty of notes while its theatre is unknown', async () => {
      wrapper = await mountServer(['ROLE_USER', 'ROLE_CAMPAIGN_CONTROLLER'], true, null)
      await wrapper.find('[data-testid="rail-notes"]').trigger('click')
      expect(wrapper.find('[data-testid="notes-panel"]').text()).not.toContain('Aucune note sur cette carte')
      expect(wrapper.find('[data-testid="notes-panel"]').text()).toContain('mission')
    })

    it('lets a pilot read the notes, not write them', async () => {
      wrapper = await mountServer(['ROLE_USER', 'PILOT'], false)
      useCampaignControl().notes.value = [NOTE] as never
      await rightClick(wrapper)
      expect(wrapper.find('[data-testid="action-group-note"]').exists()).toBe(false)
      await wrapper.find('[data-testid="rail-notes"]').trigger('click')
      expect(wrapper.find('[data-testid="note-7"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="note-edit"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="note-delete"]').exists()).toBe(false)
    })
  })
})

describe("CampaignWorkspace: the game master ends his tasks", () => {
  const GM = ['ROLE_USER', 'ROLE_CAMPAIGN_GAMEMASTER']
  const BOARD = [
    { id: 1, kind: 'attack', title: 'Attaquer Kuweires (300 cr.)', zone: 'Kuweires', reward: 300 },
    { id: 2, kind: 'free', title: 'Escorter Colt 1 (80 cr.)', text: 'Escorter Colt 1', target: [36.4, 37], reward: 80, by: 'gm' },
    { id: 3, kind: 'air', title: 'Supériorité aérienne (200 cr.)', reward: 200, by: 'gm' },
  ]
  const withBoard = (missions: unknown[] = BOARD) => ({ ...(DATA.sitac as CampaignSitac), missions }) as CampaignSitac
  let wrapper: Wrapper | null = null
  afterEach(() => {
    vi.useRealTimers()
    wrapper?.unmount()
    wrapper = null
    vi.clearAllMocks()
    confirm.mockImplementation(async () => true)
  })
  async function openBoard(roles: string[] | null = GM, view = 'full', sitac = withBoard()) {
    wrapper = await mountWorkspace(roles, view, sitac)
    await wrapper.find('[data-testid="rail-missions"]').trigger('click')
    return wrapper
  }
  /** The map read again: the save is *age* seconds old now. */
  async function reread(w: Wrapper, missions: unknown[], age: number) {
    const sitac = withBoard(missions)
    const data = { ...(w.props() as { data: CampaignData }).data, sitac, age_seconds: age }
    await w.setProps({ data, sitac, model: buildMapModel(sitac), fetchedAt: Date.now() })
  }

  it('offers it on the tasks he posted only, with no button inside a button', async () => {
    const w = await openBoard()
    expect(w.find('[data-testid="task-delete-1"]').exists()).toBe(false)
    expect(w.find('[data-testid="task-pay-1"]').exists()).toBe(false)
    expect(w.find('[data-testid="task-delete-2"]').text()).toBe('Supprimer')
    expect(w.find('[data-testid="task-pay-2"]').text()).toBe('Terminer et payer (80 cr.)')
    expect(w.find('[data-testid="task-delete-3"]').exists()).toBe(true)
    expect(w.findAll('button button')).toHaveLength(0)
  })

  it.each([
    ['a visitor', null, 'public'],
    ['a pilot', ['ROLE_USER', 'PILOT'], 'advanced'],
    ['a controller', ['ROLE_USER', 'ROLE_CAMPAIGN_CONTROLLER'], 'advanced'],
  ])('offers it not to %s', async (_who, roles, view) => {
    const w = await openBoard(roles, view)
    expect(w.findAll('[data-testid="mission-item"]')).toHaveLength(3)
    expect(w.find('[data-testid^="task-"]').exists()).toBe(false)
  })

  it('offers it not to the game master who previews a lower profile, whose click on the map opens nothing', async () => {
    const w = await openBoard()
    await w.setProps({ ownSideOnly: true })
    expect(w.find('[data-testid^="task-"]').exists()).toBe(false)
    expect(w.findComponent({ name: 'CampaignMap' }).props('closableMissions')).toEqual([])
  })

  it('deletes a task once confirmed by its name, then marks it until the map loses it', async () => {
    // GIVEN
    const w = await openBoard()
    runCampaignAction.mockResolvedValue({ key: DATA.key, id: '1', ok: true, message: 'Tâche n°2 annulée' })

    // WHEN
    await w.find('[data-testid="task-delete-2"]').trigger('click')
    await flushPromises()

    // THEN
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('Escorter Colt 1'), {
      button: { label: 'Supprimer', icon: 'fa-solid fa-trash', tone: 'danger' },
    })
    expect(runCampaignAction).toHaveBeenCalledWith(DATA.key, {
      kind: 'marker', lat: 36.4, lon: 37, text: '_task close, id 2, cancel',
    })
    expect(toast.success).toHaveBeenCalledWith('Tâche n°2 annulée')
    expect(w.emitted('refresh')).toHaveLength(1)
    expect(w.find('[data-testid="task-closing-2"]').text()).toContain('Suppression')
    expect(w.find('[data-testid="task-delete-2"]').exists()).toBe(false)
    expect(w.findComponent({ name: 'CampaignMap' }).props('closingMissions')).toEqual([2])
    expect(w.find('[data-testid="task-delete-3"]').exists()).toBe(true)

    // AND WHEN the next save no longer has it
    await reread(w, [BOARD[0], BOARD[2]], 2)
    expect(w.find('[data-testid="task-closing-2"]').exists()).toBe(false)
    expect(w.findAll('[data-testid="mission-item"]')).toHaveLength(2)
  })

  it('pays a task with its own verb and its reward, a task with no place included', async () => {
    const w = await openBoard()
    runCampaignAction.mockResolvedValue({ key: DATA.key, id: '1', ok: true, message: 'Tâche n°3 close, récompense versée' })

    await w.find('[data-testid="task-pay-3"]').trigger('click')
    await flushPromises()

    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/Supériorité aérienne.*200/), {
      button: { label: 'Terminer et payer', icon: 'fa-solid fa-coins', tone: 'primary' },
    })
    expect(runCampaignAction).toHaveBeenCalledWith(DATA.key, {
      kind: 'marker', lat: expect.any(Number), lon: expect.any(Number), text: '_task close, id 3, paid',
    })
    expect(w.find('[data-testid="task-closing-3"]').text()).not.toContain('Suppression')
  })

  it('sends nothing when he declines', async () => {
    const w = await openBoard()
    confirm.mockImplementation(async () => false)
    await w.find('[data-testid="task-delete-2"]').trigger('click')
    await flushPromises()
    expect(runCampaignAction).not.toHaveBeenCalled()
    expect(w.find('[data-testid="task-delete-2"]').exists()).toBe(true)
  })

  it('tells that the task is already gone, and leaves no button on it until the next save', async () => {
    const w = await openBoard()
    runCampaignAction.mockResolvedValue({ key: DATA.key, id: '1', ok: false, reason: 'refused', message: 'Aucune tâche ouverte n°2' })
    await w.find('[data-testid="task-delete-2"]').trigger('click')
    await flushPromises()
    expect(toast.warning).toHaveBeenCalledWith('Aucune tâche ouverte n°2')
    expect(w.find('[data-testid="task-closing-2"]').text()).toContain('Peut-être déjà close')
    expect(w.find('[data-testid="task-delete-2"]').exists()).toBe(false)
    expect(w.emitted('refresh')).toHaveLength(1)
  })

  it('says the task may be closed when the mission did not answer', async () => {
    const w = await openBoard()
    runCampaignAction.mockRejectedValue(
      Object.assign(new Error('504'), { isAxiosError: true, response: { status: 504, data: { detail: { reason: 'no_answer' } } } }),
    )
    await w.find('[data-testid="task-pay-2"]').trigger('click')
    await flushPromises()
    expect(toast.warning).toHaveBeenCalledWith("La mission n'a pas répondu")
    expect(w.find('[data-testid="task-closing-2"]').text()).toContain('Peut-être déjà close')
    expect(w.emitted('refresh')).toHaveLength(1)
  })

  it('promises no delay while the server does not run: it saves nothing', async () => {
    const w = await openBoard()
    const data = (w.props() as { data: CampaignData }).data
    await w.setProps({ data: { ...data, server_status: 'Running' } })
    runCampaignAction.mockResolvedValue({ key: DATA.key, id: '1', ok: true, message: 'ok' })
    await w.find('[data-testid="task-delete-2"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="task-closing-2"]').text()).toContain('deux minutes')
    await w.setProps({ data: { ...data, server_status: 'Paused' } })
    expect(w.find('[data-testid="task-closing-2"]').text()).not.toContain('deux minutes')
    expect(w.find('[data-testid="task-closing-2"]').text()).toContain('serveur')
  })

  it('tells that the server is stopped, and keeps the buttons', async () => {
    const w = await openBoard()
    runCampaignAction.mockRejectedValue(
      Object.assign(new Error('409'), { isAxiosError: true, response: { status: 409, data: { detail: { reason: 'server_not_running' } } } }),
    )
    await w.find('[data-testid="task-delete-2"]').trigger('click')
    await flushPromises()
    expect(toast.warning).toHaveBeenCalledWith("Le serveur n'est pas lancé")
    expect(w.find('[data-testid="task-delete-2"]').exists()).toBe(true)
  })

  it('gives the buttons back when a save written well after still has the task', async () => {
    // GIVEN a task deleted
    vi.useFakeTimers({ toFake: ['Date'] })
    const w = await openBoard()
    runCampaignAction.mockResolvedValue({ key: DATA.key, id: '1', ok: true, message: 'ok' })
    await w.find('[data-testid="task-delete-2"]').trigger('click')
    await flushPromises()

    // WHEN a save written before it, or whose age is not sure, comes THEN it stays marked
    vi.setSystemTime(Date.now() + 50_000)
    await reread(w, BOARD, 10)
    expect(w.find('[data-testid="task-closing-2"]').exists()).toBe(true)

    // WHEN a save written two minutes after still has it (the mission restarted from an older one)
    vi.setSystemTime(Date.now() + 80_000)
    await reread(w, BOARD, 5)
    expect(w.find('[data-testid="task-closing-2"]').exists()).toBe(false)
    expect(w.find('[data-testid="task-delete-2"]').exists()).toBe(true)
  })

  it('opens the panel on the task clicked on the map', async () => {
    wrapper = await mountWorkspace(GM, 'full', withBoard())
    const map = wrapper.findComponent({ name: 'CampaignMap' })
    expect(map.props('closableMissions')).toEqual([2, 3])
    map.vm.$emit('missionClick', 2)
    await flushPromises()
    expect(wrapper.find('[data-testid="mission-row-2"]').classes()).toContain('bg-veaf-50')
    expect(wrapper.find('[data-testid="task-delete-2"]').exists()).toBe(true)
  })
})
