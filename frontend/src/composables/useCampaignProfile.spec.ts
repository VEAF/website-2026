// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { PROFILE_STORAGE_KEY, useCampaignProfile } from '@/composables/useCampaignProfile'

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

  it('starts on the standard pilot view for a game master, on their own level for the others', () => {
    expect(useCampaignProfile(ref('full')).profile.value).toBe('advanced')
    expect(useCampaignProfile(ref('advanced')).profile.value).toBe('advanced')
    expect(useCampaignProfile(ref('public')).profile.value).toBe('public')
  })

  it('offers the profiles up to the real level: none to a visitor, two to an advanced pilot, three to a game master', () => {
    expect(useCampaignProfile(ref('public')).allowed.value).toEqual([])
    expect(useCampaignProfile(ref('advanced')).allowed.value).toEqual(['public', 'advanced'])
    expect(useCampaignProfile(ref('full')).allowed.value).toEqual(['public', 'advanced', 'full'])
  })

  it('refuses a profile above the real level', () => {
    const p = useCampaignProfile(ref('advanced'))
    p.setProfile('full')
    expect(p.profile.value).toBe('advanced')
    const visitor = useCampaignProfile(ref('public'))
    visitor.setProfile('advanced')
    expect(visitor.profile.value).toBe('public')
  })

  it('starts with every capability of the profile ticked, and choosing a profile ticks them again', () => {
    const p = useCampaignProfile(ref('full'))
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

  it('does not trust a stored profile above the real level, nor garbage', () => {
    localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify({ profile: 'full', off: ['enemySupply'] }))
    const p = useCampaignProfile(ref('advanced'))
    expect(p.profile.value).toBe('advanced')
    expect([...p.disabled.value]).toEqual([])

    localStorage.setItem(PROFILE_STORAGE_KEY, '{not json')
    expect(useCampaignProfile(ref('full')).profile.value).toBe('advanced')
  })

  it('follows the real level when it changes (the first answer may come after the composable)', () => {
    const view = ref<string | undefined>(undefined)
    const p = useCampaignProfile(view)
    expect(p.allowed.value).toEqual([])
    view.value = 'full'
    expect(p.profile.value).toBe('advanced')
    expect(p.allowed.value).toHaveLength(3)
  })
})
