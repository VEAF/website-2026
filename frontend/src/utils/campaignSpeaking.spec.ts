import { describe, expect, it } from 'vitest'
import { speakingPlayers } from '@/utils/campaignSpeaking'

describe('speakingPlayers: which pilots of the map are talking on the radio', () => {
  it('matches the exact name', () => {
    expect(speakingPlayers(['Zip', 'Rico'], [{ name: 'Zip', guard: false }])).toEqual(new Map([['Zip', false]]))
  })

  it('ignores case and spaces at the edges when no name matches exactly', () => {
    expect(speakingPlayers(['Zip'], [{ name: '  zIP ', guard: false }])).toEqual(new Map([['Zip', false]]))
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
    expect(result.get('Zip')).toBe(true)
  })
})
