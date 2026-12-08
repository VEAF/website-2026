import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CAMPAIGN_LOCALES,
  campaignLocale,
  setCampaignLocale,
  useCampaignMessages,
} from '@/composables/useCampaignMessages'
import { readPrefs } from '@/utils/campaignPrefs'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
})
import { DELIVERY_HOWS, DELIVERY_PHASES, UNIT_ROLES } from '@/utils/campaign'

describe('campaign messages', () => {
  it.each(CAMPAIGN_LOCALES)('has a text for every delivery phase and kind in %s', (locale) => {
    const { t } = useCampaignMessages(locale)
    for (const phase of DELIVERY_PHASES) expect(t(`phase.${phase}`, {}, 'MISSING')).not.toBe('MISSING')
    for (const how of DELIVERY_HOWS) expect(t(`how.${how}`, {}, 'MISSING')).not.toBe('MISSING')
  })

  it.each(CAMPAIGN_LOCALES)('names every unit family in %s', (locale) => {
    const { t } = useCampaignMessages(locale)
    const names = UNIT_ROLES.map((role) => t(`role.${role}`, {}, 'MISSING'))
    expect(names).not.toContain('MISSING')
    expect(new Set(names).size).toBe(UNIT_ROLES.length)
  })

  it('names a timer "minuteur" in French and "timer" in English', () => {
    expect(useCampaignMessages('fr').t('how.timer')).toBe('Minuteur (aucun véhicule)')
    expect(useCampaignMessages('en').t('how.timer')).toBe('Timer (no vehicle)')
  })

  it.each(CAMPAIGN_LOCALES)('names each view level in %s', (locale) => {
    const { t } = useCampaignMessages(locale)
    const labels = ['public', 'advanced', 'full'].map((v) => t(`level.${v}`, {}, 'MISSING'))
    expect(labels).not.toContain('MISSING')
    expect(new Set(labels).size).toBe(3)
  })

  it('never calls a timer a convoy', () => {
    for (const locale of CAMPAIGN_LOCALES) {
      const { t } = useCampaignMessages(locale)
      expect(t('how.timer')).not.toBe(t('how.convoy'))
      expect(t('how.timer').toLowerCase()).not.toMatch(/convo/)
    }
  })

  it('says "about" for an estimated arrival, in both languages', () => {
    expect(useCampaignMessages('fr').t('etaAbout', { t: '10 min' })).toBe('arrivée dans environ 10 min')
    expect(useCampaignMessages('en').t('etaAbout', { t: '10 min' })).toBe('arrival in about 10 min')
  })

  it('shows the French texts by default, like the rest of the site', () => {
    expect(useCampaignMessages().t('phase.on_road')).toBe(useCampaignMessages('fr').t('phase.on_road'))
  })

  it('shows an unknown phase as written', () => {
    expect(useCampaignMessages().t('phase.new_phase', {}, 'new_phase')).toBe('new_phase')
  })
})

describe('the language selector', () => {
  afterEach(() => setCampaignLocale('fr'))

  it('switches every text that follows the page language, and remembers the choice in the browser', () => {
    const { t } = useCampaignMessages()
    expect(t('missions')).toBe('Missions')
    expect(t('players')).toBe('Joueurs en vol')

    setCampaignLocale('en')

    expect(campaignLocale.value).toBe('en')
    expect(t('players')).toBe('Players in flight')
    expect(useCampaignMessages().locale.value).toBe('en')
    expect(readPrefs().locale).toBe('en')
  })

  it('keeps an explicit language whatever the selector says', () => {
    setCampaignLocale('en')
    expect(useCampaignMessages('fr').t('players')).toBe('Joueurs en vol')
  })
})
