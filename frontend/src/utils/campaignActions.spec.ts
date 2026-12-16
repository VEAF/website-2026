import { describe, expect, it } from 'vitest'
import {
  actionErrorNotice,
  actionNotice,
  actionRole,
  freeTaskText,
  markerCommands,
  profileRole,
  typedCommand,
} from '@/utils/campaignActions'
import { PROFILES } from '@/utils/campaign'
import { useCampaignMessages } from '@/composables/useCampaignMessages'

const { t } = useCampaignMessages('fr')

describe('actionRole', () => {
  it("takes the backend's action_role", () => {
    expect(actionRole('game_master')).toBe('game_master')
    expect(actionRole('controller')).toBe('controller')
    expect(actionRole('pilot')).toBe('pilot')
  })

  it('gives a visitor, and a role the page does not know, no role', () => {
    expect(actionRole(null)).toBeNull()
    expect(actionRole(undefined)).toBeNull()
    expect(actionRole('advanced')).toBeNull()
    expect(actionRole('')).toBeNull()
  })
})

describe('markerCommands', () => {
  it('offers a visitor nothing', () => {
    expect(markerCommands(null)).toEqual([])
  })

  it('offers a pilot and a controller the smokes and the signal flares, nothing that costs or destroys', () => {
    for (const role of ['pilot', 'controller'] as const) {
      const commands = markerCommands(role)
      expect(commands.map((c) => c.text)).toContain('-smoke, color red')
      expect(commands.map((c) => c.text)).toContain('-signal, color green')
      expect(new Set(commands.map((c) => c.group))).toEqual(new Set(['smoke', 'signal']))
      expect(commands.some((c) => c.confirm)).toBe(false)
    }
  })

  it('adds the illumination, the shelling and the tasks for the game master, the fires confirmed first', () => {
    const commands = markerCommands('game_master')
    const byId = Object.fromEntries(commands.map((c) => [c.id, c]))
    expect(byId.light).toMatchObject({ text: '-light', confirm: true })
    expect(byId.shell).toMatchObject({ text: '-shell', confirm: true })
    expect(byId['task.defend']).toMatchObject({ text: '_task defend' })
    expect(byId['task.free']).toMatchObject({ asks: 'taskText' })
    expect(byId['task.free'].text).toBeUndefined()
  })

  it('offers under a profile what that profile may do, never more than the role', () => {
    expect(profileRole('game_master', 'full')).toBe('game_master')
    expect(profileRole('game_master', 'controller')).toBe('controller')
    expect(profileRole('game_master', 'advanced')).toBe('pilot')
    expect(profileRole('game_master', 'public')).toBe('pilot')
    expect(profileRole('controller', 'controller')).toBe('controller')
    expect(profileRole('controller', 'advanced')).toBe('pilot')
    // a pilot keeps his commands whatever the profile, a visitor has none
    for (const profile of PROFILES) {
      expect(profileRole('pilot', profile)).toBe('pilot')
      expect(profileRole(null, profile)).toBeNull()
    }
  })

  it('gives every entry a label', () => {
    for (const c of markerCommands('game_master')) expect(t(`action.${c.id}`, {}, '')).not.toBe('')
  })
})

describe('freeTaskText and typedCommand', () => {
  it("writes a free task's order on one line", () => {
    expect(freeTaskText('  Escort the convoy\n to Kutaisi ')).toBe('_task free, text Escort the convoy to Kutaisi')
    expect(freeTaskText('   ')).toBeNull()
  })

  it('trims a typed command and refuses an empty or too long one', () => {
    expect(typedCommand('  -smoke, color red ')).toBe('-smoke, color red')
    expect(typedCommand('')).toBeNull()
    expect(typedCommand('x'.repeat(201))).toBeNull()
  })
})

describe('actionNotice', () => {
  it("tells the mission's message when it ran", () => {
    expect(actionNotice({ key: 'k', id: '1', ok: true, message: 'Zip (site) : fumigène rouge' }, t)).toEqual({
      ok: true,
      text: 'Zip (site) : fumigène rouge',
    })
    expect(actionNotice({ key: 'k', id: '1', ok: true }, t).text).toBe(t('action.done'))
  })

  it('tells why the mission refused, with its message', () => {
    const notice = actionNotice({ key: 'k', id: '1', ok: false, reason: 'level', message: 'Commande refusée' }, t)
    expect(notice.ok).toBe(false)
    expect(notice.text).toBe('Commande refusée')
    expect(actionNotice({ key: 'k', id: '1', ok: false, reason: 'level' }, t).text).toBe(t('action.refused.level'))
    expect(actionNotice({ key: 'k', id: '1', ok: false, reason: 'weird' }, t).text).toBe(t('action.refused.unknown'))
  })

  it('tells a refusal before the mission by its reason', () => {
    expect(actionErrorNotice('rate_limited', t)).toBe(t('action.error.rate_limited'))
    expect(actionErrorNotice('something', t)).toBe(t('action.error.bot_error'))
  })
})
