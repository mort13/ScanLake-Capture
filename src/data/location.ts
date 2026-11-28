import { GRAVITY_WELLS } from './deposits'
import { REGIONS_BY_GRAVITY_WELL } from './regions'
import type { Session } from '../types'

/** Where a session is: system, gravity well (body) and region ('' = none). */
export interface Location {
  system: string
  gravityWell: string
  region: string
}

export function sessionLocation(session: Session): Location {
  return { system: session.system, gravityWell: session.gravityWell, region: session.region }
}

/**
 * One field of a location edited. A new system drops a body it does not have and a new body
 * drops a region it does not have, so a stale pair (Pyro / Daymar) cannot be applied by mistake.
 */
export function editLocation(loc: Location, field: keyof Location, value: string): Location {
  if (loc[field] === value) return loc
  const next = { ...loc, [field]: value }
  if (field === 'system' && !(GRAVITY_WELLS[value] ?? []).includes(next.gravityWell)) {
    next.gravityWell = ''
  }
  if (field !== 'region' && !(REGIONS_BY_GRAVITY_WELL[next.gravityWell] ?? []).includes(next.region)) {
    next.region = ''
  }
  return next
}

/** System and body are required, as when a session is created. */
export function locationValid(loc: Location): boolean {
  return loc.system.trim() !== '' && loc.gravityWell.trim() !== ''
}

export function sameLocation(a: Location, b: Location): boolean {
  return a.system.trim() === b.system.trim()
    && a.gravityWell.trim() === b.gravityWell.trim()
    && a.region.trim() === b.region.trim()
}

/** The session at a new location; scans saved from now on take it, saved scans keep theirs. */
export function relocate(session: Session, loc: Location): Session {
  return {
    ...session,
    system: loc.system.trim(),
    gravityWell: loc.gravityWell.trim(),
    region: loc.region.trim(),
  }
}
