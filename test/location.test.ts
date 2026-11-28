import { describe, expect, it } from 'vitest'
import {
  editLocation, locationValid, relocate, sameLocation, sessionLocation, type Location,
} from '../src/data/location'
import type { Session } from '../src/types'

const daymar: Location = { system: 'Stanton', gravityWell: 'Daymar', region: '' }

function session(over: Partial<Session> = {}): Session {
  return {
    sessionId: 's1', userId: 'u1', userName: 'Miner', org: '',
    system: 'Stanton', gravityWell: 'Daymar', region: '',
    createdAt: '2026-11-28T10:00:00.000Z', status: 'active',
    scanCount: 4, batchesUploaded: 0, pendingScans: 4,
    clusterHistory: ['c1', 'c2'],
    ...over,
  }
}

describe('editLocation', () => {
  it('drops a body the new system does not have, and its region', () => {
    const start = { system: 'Stanton', gravityWell: 'Microtech', region: 'ST-5U5-TLC' }
    expect(editLocation(start, 'system', 'Pyro')).toEqual({ system: 'Pyro', gravityWell: '', region: '' })
  })

  it('keeps a body the new system also has', () => {
    const next = editLocation({ system: 'Stanton', gravityWell: 'Deep Space', region: '' }, 'system', 'Pyro')
    expect(next.gravityWell).toBe('Deep Space')
  })

  it('drops a region the new body does not have', () => {
    const start = { system: 'Stanton', gravityWell: 'Deep Space', region: 'Yela Belt' }
    expect(editLocation(start, 'gravityWell', 'Daymar').region).toBe('')
    // ...and keeps one it has
    expect(editLocation({ ...start, gravityWell: 'Daymar' }, 'gravityWell', 'Deep Space').region).toBe('Yela Belt')
  })

  it('leaves a typed region alone while only the region changes', () => {
    expect(editLocation(daymar, 'region', 'my own spot')).toEqual({ ...daymar, region: 'my own spot' })
  })

  it('changes nothing when the value is the same (re-picking a body keeps a typed region)', () => {
    const typed = { ...daymar, region: 'my own spot' }
    expect(editLocation(typed, 'gravityWell', 'Daymar')).toBe(typed)
  })
})

describe('locationValid / sameLocation', () => {
  it('needs a system and a body, region optional', () => {
    expect(locationValid(daymar)).toBe(true)
    expect(locationValid({ ...daymar, gravityWell: ' ' })).toBe(false)
    expect(locationValid({ ...daymar, system: '' })).toBe(false)
  })

  it('ignores surrounding spaces', () => {
    expect(sameLocation(daymar, { system: ' Stanton', gravityWell: 'Daymar ', region: ' ' })).toBe(true)
    expect(sameLocation(daymar, { ...daymar, region: 'Yela Belt' })).toBe(false)
  })
})

describe('relocate', () => {
  it('changes the location only, trimmed; clusters and counts stay', () => {
    const before = session()
    const after = relocate(before, { system: ' Pyro ', gravityWell: 'Bloom', region: ' ' })
    expect(sessionLocation(after)).toEqual({ system: 'Pyro', gravityWell: 'Bloom', region: '' })
    expect(after).toEqual({ ...before, system: 'Pyro', gravityWell: 'Bloom', region: '' })
    expect(before.system).toBe('Stanton') // not mutated
  })
})
