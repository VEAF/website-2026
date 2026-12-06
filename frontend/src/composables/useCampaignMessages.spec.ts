import { describe, expect, it } from 'vitest'
import { CAMPAIGN_LOCALES, useCampaignMessages } from '@/composables/useCampaignMessages'
import { DELIVERY_HOWS, DELIVERY_PHASES } from '@/utils/campaign'

describe('campaign messages', () => {
  it.each(CAMPAIGN_LOCALES)('has a text for every delivery phase and kind in %s', (locale) => {
    const { t } = useCampaignMessages(locale)
    for (const phase of DELIVERY_PHASES) expect(t(`phase.${phase}`, {}, 'MISSING')).not.toBe('MISSING')
    for (const how of DELIVERY_HOWS) expect(t(`how.${how}`, {}, 'MISSING')).not.toBe('MISSING')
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
