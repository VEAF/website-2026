// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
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

  it('ignores a capability the current profile does not have', () => {
    const p = useCampaignProfile(ref('full'))
    p.toggle('enemyResources')
    expect([...p.disabled.value]).toEqual([])
  })

  it('keeps the profile and the unticked capabilities for the next page load', () => {
    const first = useCampaignProfile(ref('full'))
    first.setProfile('full')
    first.toggle('enemyHiddenUnits')

    const second = useCampaignProfile(ref('full'))
    expect(second.profile.value).toBe('full')
    expect([...second.disabled.value]).toEqual(['enemyHiddenUnits'])
  })

  it('brings a stored profile above the real level back to the highest one allowed', () => {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ profile: 'full', off: ['enemySupply', 'ownUnits'] }))
    const advanced = useCampaignProfile(ref('advanced'))
    expect(advanced.profile.value).toBe('advanced')
    expect([...advanced.disabled.value]).toEqual(['ownUnits'])
    expect(useCampaignProfile(ref('public')).profile.value).toBe('public')
    expect(useCampaignProfile(ref('full')).profile.value).toBe('full')
  })

  it('falls back on Public for unreadable preferences', () => {
    localStorage.setItem(PREFS_KEY, '{not json')
    expect(useCampaignProfile(ref('full')).profile.value).toBe('public')
  })

  it('writes into the same key as the layers (nothing is lost)', () => {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ base: 'topo', hidden: ['units'] }))
    useCampaignProfile(ref('full')).setProfile('advanced')
    expect(JSON.parse(localStorage.getItem(PREFS_KEY)!)).toEqual({ base: 'topo', hidden: ['units'], profile: 'advanced', off: [] })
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
