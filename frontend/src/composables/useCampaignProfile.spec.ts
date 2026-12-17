// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { useCampaignProfile } from '@/composables/useCampaignProfile'
import { PREFS_KEY } from '@/utils/campaignPrefs'

// Node's own (empty) `localStorage` global shadows the DOM one here: a plain in-memory one instead
const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
})

describe('useCampaignProfile', () => {
  beforeEach(() => localStorage.clear())

  it('starts a campaign on Public, a game master on Maître de jeu', () => {
    expect(useCampaignProfile(ref('full')).profile.value).toBe('full')
    expect(useCampaignProfile(ref('advanced')).profile.value).toBe('public')
    expect(useCampaignProfile(ref('public')).profile.value).toBe('public')
  })

  it('offers the profiles up to the real level: none to a visitor, two to an advanced pilot, four to a game master', () => {
    expect(useCampaignProfile(ref('public')).allowed.value).toEqual([])
    expect(useCampaignProfile(ref('advanced')).allowed.value).toEqual(['public', 'advanced'])
    expect(useCampaignProfile(ref('full')).allowed.value).toEqual(['public', 'advanced', 'controller', 'full'])
  })

  it('offers Contrôleur to a controller and to a game master only', () => {
    const controller = (view: string) => useCampaignProfile(ref(view), ref(false), ref(true)).allowed.value
    expect(controller('advanced')).toEqual(['public', 'advanced', 'controller'])
    expect(controller('full')).toEqual(['public', 'advanced', 'controller', 'full'])
    expect(controller('public')).toEqual([])
    const pilot = useCampaignProfile(ref('advanced'))
    pilot.setProfile('controller')
    expect(pilot.profile.value).toBe('public')
  })

  it("opens a controller's map on Contrôleur, a campaign's and a server's", () => {
    expect(useCampaignProfile(ref('advanced'), ref(false), ref(true)).profile.value).toBe('controller')
    expect(useCampaignProfile(ref('advanced'), ref(true), ref(true)).profile.value).toBe('controller')
    // a pilot and a game master have their own start; who is both a game master and a controller is a game master
    expect(useCampaignProfile(ref('advanced'), ref(true)).profile.value).toBe('advanced')
    expect(useCampaignProfile(ref('full'), ref(false), ref(true)).profile.value).toBe('full')
    expect(useCampaignProfile(ref('full'), ref(true), ref(true)).profile.value).toBe('full')
  })

  it('remembers the profile a controller picks, at his next opening', () => {
    const open = () => useCampaignProfile(ref('advanced'), ref(false), ref(true))
    open().setProfile('advanced')
    expect(open().profile.value).toBe('advanced')
    // his own memory: nobody else reads it on the same browser
    expect(useCampaignProfile(ref('full'), ref(false), ref(true)).profile.value).toBe('full')
    expect(useCampaignProfile(ref('advanced')).profile.value).toBe('public')
    open().setProfile('controller')
    expect(open().profile.value).toBe('controller')
  })

  it('opens on Contrôleur where an old version of the page left Pilote in the browser', () => {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ base: 'topo', profile: 'advanced' }))
    expect(useCampaignProfile(ref('advanced'), ref(false), ref(true)).profile.value).toBe('controller')
  })

  it('gives Contrôleur the capabilities of Pilote', () => {
    const p = useCampaignProfile(ref('advanced'), ref(false), ref(true))
    expect(p.capabilities.value).toEqual(['ownUnits', 'enemyDetectedUnits', 'ownSupply'])
  })

  it('refuses a profile above the real level', () => {
    const p = useCampaignProfile(ref('advanced'))
    p.setProfile('advanced')
    p.setProfile('full')
    expect(p.profile.value).toBe('advanced')
    const visitor = useCampaignProfile(ref('public'))
    visitor.setProfile('advanced')
    expect(visitor.profile.value).toBe('public')
  })

  it('starts with every capability of the profile ticked, and choosing a profile ticks them again', () => {
    const p = useCampaignProfile(ref('full'))
    expect(p.capabilities.value).toHaveLength(6)
    expect([...p.disabled.value]).toEqual([])
    p.setProfile('advanced')
    expect(p.capabilities.value).toEqual(['ownUnits', 'enemyDetectedUnits', 'ownSupply'])
    expect([...p.disabled.value]).toEqual([])

    p.toggle('ownUnits')
    expect([...p.disabled.value]).toEqual(['ownUnits'])
    p.toggle('ownUnits')
    expect([...p.disabled.value]).toEqual([])

    p.toggle('ownSupply')
    p.setProfile('full')
    expect(p.capabilities.value).toHaveLength(6)
    expect([...p.disabled.value]).toEqual([])
    p.setProfile('public')
    expect(p.capabilities.value).toEqual([])
  })

  it("starts a server's map without the undetected enemies, at each visit and each profile chosen", async () => {
    const liveOnly = ref(false)
    const p = useCampaignProfile(ref('full'), liveOnly)
    p.setProfile('full')
    p.toggle('ownUnits')
    p.toggle('ownUnits')

    // what was ticked on a campaign does not follow
    liveOnly.value = true
    await nextTick()
    expect(p.profile.value).toBe('full')
    expect([...p.disabled.value]).toEqual(['enemyHiddenUnits'])

    p.toggle('enemyHiddenUnits')
    expect([...p.disabled.value]).toEqual([])
    p.setProfile('advanced')
    expect([...p.disabled.value]).toEqual([])
    p.setProfile('full')
    expect([...p.disabled.value]).toEqual(['enemyHiddenUnits'])

    // and the campaign starts again with everything
    liveOnly.value = false
    await nextTick()
    expect([...p.disabled.value]).toEqual([])
  })

  it('ignores a capability the current profile does not have', () => {
    const p = useCampaignProfile(ref('full'))
    p.setProfile('advanced')
    p.toggle('enemyResources')
    expect([...p.disabled.value]).toEqual([])
  })

  it('keeps the profile and the unticked capabilities while the page lives, not for the next page load', () => {
    for (const level of ['public', 'advanced', 'full']) {
      const view = ref(level)
      const first = useCampaignProfile(view)
      first.setProfile(level as 'public' | 'advanced' | 'full')
      first.toggle(first.capabilities.value[0])
      expect(first.profile.value).toBe(level)

      // a refresh changes the data, not the page: the same composable keeps its state
      view.value = level
      expect(first.profile.value).toBe(level)

      // a new page load starts again, with the default capabilities
      const reloaded = useCampaignProfile(ref(level))
      expect(reloaded.profile.value).toBe(level === 'full' ? 'full' : 'public')
      expect([...reloaded.disabled.value]).toEqual([])
    }
  })

  it('keeps no preview of a game master: the next opening has his tools again', () => {
    for (const preview of ['public', 'advanced', 'controller'] as const) {
      const first = useCampaignProfile(ref('full'), ref(false), ref(true))
      first.setProfile(preview)
      expect(first.profile.value).toBe(preview)
      expect(useCampaignProfile(ref('full'), ref(false), ref(true)).profile.value).toBe('full')
    }
    expect(localStorage.getItem(PREFS_KEY)).toBeNull()
  })

  it('writes nothing about the profile in the browser, and ignores what an older version wrote', () => {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ base: 'topo', profile: 'public', off: ['ownUnits'] }))
    const p = useCampaignProfile(ref('full'))
    expect(p.profile.value).toBe('full')
    p.setProfile('full')
    p.toggle('enemySupply')
    expect(JSON.parse(localStorage.getItem(PREFS_KEY)!)).toEqual({ base: 'topo', profile: 'public', off: ['ownUnits'] })
  })

  it('follows the real level when it changes (the first answer may come after the composable)', () => {
    const view = ref<string | undefined>(undefined)
    const p = useCampaignProfile(view)
    expect(p.allowed.value).toEqual([])
    view.value = 'full'
    expect(p.profile.value).toBe('full')
    expect(p.allowed.value).toHaveLength(4)
  })
})
