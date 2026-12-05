import { describe, expect, it } from 'vitest'
import { aircraftLabel, formatBotDateTime, formatDuration, formatFlightHours, formatMetricValue, shortWeekLabel } from './dcsStats'

describe('formatFlightHours', () => {
  it('shows minutes under one hour and whole hours above', () => {
    expect(formatFlightHours(1800)).toBe('30 min')
    expect(formatFlightHours(5400)).toBe('2 h')
  })
})

describe('formatDuration', () => {
  it('pads the minutes after the hours', () => {
    expect(formatDuration(7500)).toBe('2 h 05')
    expect(formatDuration(2700)).toBe('45 min')
  })
})

describe('formatMetricValue', () => {
  it('formats each metric in its own unit', () => {
    expect(formatMetricValue('playtime', 36000)).toBe('10 h')
    expect(formatMetricValue('kd_ratio', 4.5)).toBe('4.50')
    expect(formatMetricValue('ships', 12)).toBe('12')
  })
})

describe('shortWeekLabel', () => {
  it('keeps the ISO week number only', () => {
    expect(shortWeekLabel('2026-W08')).toBe('S08')
    expect(shortWeekLabel('unexpected')).toBe('unexpected')
  })
})

describe('aircraftLabel', () => {
  it('replaces underscores with spaces', () => {
    expect(aircraftLabel('F-16C_50')).toBe('F-16C 50')
  })
})

describe('formatBotDateTime', () => {
  it('reads a naive timestamp as UTC', () => {
    const expected = new Date(Date.UTC(2026, 11, 1, 20, 0)).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })
    expect(formatBotDateTime('2026-12-01T20:00:00')).toBe(expected)
    expect(formatBotDateTime('2026-12-01T20:00:00+00:00')).toBe(expected)
  })

  it('shows a dash when there is no date and the raw text when it does not parse', () => {
    expect(formatBotDateTime(null)).toBe('-')
    expect(formatBotDateTime('soon')).toBe('soon')
  })
})
