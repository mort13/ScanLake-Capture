import { v4 as uuidv4 } from 'uuid'
import type { UserProfile, UserSettings } from '../types'

const PROFILE_KEY = 'scanlake_user_profile'
const SETTINGS_KEY = 'scanlake_user_settings'

/** 32 random bytes, base64url without padding. */
function newIdKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function loadProfile(): UserProfile {
  const stored = localStorage.getItem(PROFILE_KEY)
  if (stored) {
    const parsed = JSON.parse(stored) as UserProfile
    // Backfill the device key for profiles that predate it
    if (!parsed.idKey) {
      parsed.idKey = newIdKey()
      saveProfile(parsed)
    }
    return parsed
  }
  const profile: UserProfile = {
    userId: uuidv4(),
    idKey: newIdKey(),
    userName: '',
    org: '',
    email: '',
  }
  localStorage.setItem(PROFILE_KEY, JSON.stringify(profile))
  return profile
}

function saveProfile(profile: UserProfile): void {
  localStorage.setItem(PROFILE_KEY, JSON.stringify(profile))
}

const DEFAULT_HOTKEYS = { capture: 'F9', save: 'F10', newCluster: 'F11' }

const DEFAULT_SHIP_PROFILE = 'mole_relative_anchors_crnn.json'

function loadSettings(): UserSettings {
  const stored = localStorage.getItem(SETTINGS_KEY)
  if (stored) {
    const parsed = JSON.parse(stored) as UserSettings
    // Backfill hotkeys for existing saves that predate this field
    if (!parsed.hotkeys) {
      parsed.hotkeys = { ...DEFAULT_HOTKEYS }
    }
    // Backfill selectedShipProfile for existing saves
    if (!parsed.selectedShipProfile) {
      parsed.selectedShipProfile = DEFAULT_SHIP_PROFILE
    }
    // Backfill captureResolution for existing saves
    if (parsed.captureResolution === undefined) {
      parsed.captureResolution = ''
    }
    // Ship positions are opt-in
    parsed.uploadPositions = parsed.uploadPositions === true
    return parsed
  }
  return { autoArchive: false, autoDownload: false, hotkeys: { ...DEFAULT_HOTKEYS }, selectedShipProfile: DEFAULT_SHIP_PROFILE, captureResolution: '', uploadPositions: false }
}

function saveSettings(settings: UserSettings): void {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings))
}

export const UserStore = {
  loadProfile,
  saveProfile,
  loadSettings,
  saveSettings,
}
