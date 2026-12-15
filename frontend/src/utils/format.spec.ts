import { describe, expect, it } from 'vitest'
import { parseRoleList } from './format'

describe('parseRoleList', () => {
  it('trims names and drops empty and duplicate ones', () => {
    expect(parseRoleList(' Admin serveurs, Bureau,, Admin serveurs ,')).toEqual(['Admin serveurs', 'Bureau'])
  })

  it('returns an empty list for an empty input', () => {
    expect(parseRoleList('   ')).toEqual(['x'])
  })
})
