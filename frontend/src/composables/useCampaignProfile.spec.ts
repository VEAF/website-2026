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

  it('starts on Public whatever the real level', () => {
    expect(useCampaignProfile(ref('full')).profile.value).toBe('public')
    expect(useCampaignProfile(ref('advanced')).profile.value).toBe('public')
    expect(useCampaignProfile(ref('public')).profile.value).toBe('public')
  })

  it('offers the profiles up to the real level: none to a visitor, two to an advanced pilot, three to a game master', () => {
    expect(useCampaignProfile(ref('public')).allowed.value).toEqual([])
    expect(useCampaignProfile(ref('advanced')).allowed.value).toEqual(['public', 'advanced'])
    expect(useCampaignProfile(ref('full')).allowed.value).toEqual(['public', 'advanced', 'full'])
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
    expect(p.capabilities.value).toEqual([])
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

      // a new page load starts again: Public, its default capabilities
      const reloaded = useCampaignProfile(ref(level))
      expect(reloaded.profile.value).toBe('public')
      expect([...reloaded.disabled.value]).toEqual([])
    }
  })

  it('writes nothing about the profile in the browser, and ignores what an older version wrote', () => {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ base: 'topo', profile: 'full', off: ['ownUnits'] }))
    const p = useCampaignProfile(ref('full'))
    expect(p.profile.value).toBe('public')
    p.setProfile('full')
    p.toggle('enemySupply')
    expect(JSON.parse(localStorage.getItem(PREFS_KEY)!)).toEqual({ base: 'topo', profile: 'full', off: ['ownUnits'] })
  })

  it('follows the real level when it changes (the first answer may come after the composable)', () => {
    const view = ref<string | undefined>(undefined)
    const p = useCampaignProfile(view)
    expect(p.allowed.value).toEqual([])
    view.value = 'full'
    expect(p.profile.value).toBe('public')
    expect(p.allowed.value).toHaveLength(3)
  })
})
