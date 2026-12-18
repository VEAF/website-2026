import { describe, expect, it } from 'vitest'
import { haloColours, speakingPlayers } from '@/utils/campaignSpeaking'
import { GUARD_RGB, radioColour } from '@/utils/radioColours'

describe('speakingPlayers: which pilots of the map are talking on the radio', () => {
  it('matches the exact name', () => {
    expect(speakingPlayers(['Zip', 'Rico'], [{ name: 'Zip', guard: false }])).toEqual(new Map([['Zip', { guard: false, colours: ['green'] }]]))
  })

  it('ignores case and spaces at the edges when no name matches exactly', () => {
    expect(speakingPlayers(['Zip'], [{ name: '  zIP ', guard: false }])).toEqual(new Map([['Zip', { guard: false, colours: ['green'] }]]))
  })

  it('prefers the exact name over a look-alike', () => {
    const result = speakingPlayers(['Zip', 'zip'], [{ name: 'Zip', guard: false }])
    expect([...result.keys()]).toEqual(['Zip'])
  })

  it('highlights nothing, without an error, when no pilot matches', () => {
    expect(speakingPlayers(['Zip'], [{ name: 'Controller', guard: false }, { name: '?', guard: false }]).size).toBe(0)
    expect(speakingPlayers([], [{ name: 'Zip', guard: false }]).size).toBe(0)
    expect(speakingPlayers(['Zip'], []).size).toBe(0)
  })

  it('marks the guard when the pilot is heard on it', () => {
    const result = speakingPlayers(['Zip'], [{ name: 'Zip', guard: false }, { name: 'Zip', guard: true }])
    expect(result.get('Zip')?.guard).toBe(true)
  })
})

describe('the colour of the pilot who talks (FEAT-SITAC-CARD-CONTENT 03)', () => {
  const rgb = (id: string) => radioColour(id).rgb

  it('takes the colour of the radio that hears him, radio 1 green when none is given', () => {
    expect(haloColours(speakingPlayers(['Zip'], [{ name: 'Zip', guard: false, colour: 'purple' }]).get('Zip'))).toEqual([rgb('purple'), rgb('purple')])
    expect(haloColours(speakingPlayers(['Zip'], [{ name: 'Zip', guard: false }]).get('Zip'))).toEqual([rgb('green'), rgb('green')])
  })

  it('stays red on the guard, whatever the radio', () => {
    const heard = speakingPlayers(['Zip'], [{ name: 'Zip', guard: false, colour: 'orange' }, { name: 'Zip', guard: true, colour: 'cyan' }])
    expect(haloColours(heard.get('Zip'))).toEqual([GUARD_RGB, GUARD_RGB])
  })

  it('draws one ring per radio, two at most, the lowest radio numbers first', () => {
    const speakers = ['orange', 'cyan', 'pink'].map((colour) => ({ name: 'Zip', guard: false, colour }))
    expect(speakingPlayers(['Zip'], speakers).get('Zip')?.colours).toEqual(['orange', 'cyan'])
    expect(haloColours(speakingPlayers(['Zip'], speakers).get('Zip'))).toEqual([rgb('orange'), rgb('cyan')])
  })

  it('draws one ring for two radios of the same colour, and nothing for a pilot silent', () => {
    const speakers = [{ name: 'Zip', guard: false, colour: 'teal' }, { name: 'Zip', guard: false, colour: 'teal' }]
    expect(speakingPlayers(['Zip'], speakers).get('Zip')?.colours).toEqual(['teal'])
    expect(haloColours(undefined)).toBeNull()
  })
})
