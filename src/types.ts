import type { ShipPosition } from './ocr/ShipPosition'

export interface UserProfile {
  userId: string // uuid4
  /** This browser's device key: private, sent only to ScanLake Auth and Store (never in a file). */
  idKey: string
  userName: string
  org: string
  email?: string // optional, for recovery
}

/** Response of the auth worker's GET /api/me (Discord login, scope `identify`). */
export interface AccountInfo {
  discord: {
    id: string
    username: string
    globalName: string | null
    avatarUrl: string | null
  }
  primaryUserId: string | null
  userIds: string[] // uuid4, all IDs linked to this Discord account
  profile: {
    userName: string
    org: string
  }
}

export interface UserSettings {
  autoArchive: boolean
  autoDownload: boolean
  hotkeys: {
    capture: string
    save: string
    newCluster: string
  }
  selectedShipProfile: string
  /** Fixed capture resolution, e.g. "1920x1080". Empty / undefined = auto-detect. */
  captureResolution?: string
  /**
   * Upload the ship positions read from the game's debug text (the optional `positions` file).
   * They are always kept locally and in downloaded batches. Default off.
   */
  uploadPositions?: boolean
}

export type SessionStatus = 'active' | 'closed' | 'archived'

export interface Session {
  sessionId: string // uuid4
  userId: string // uuid4
  userName: string
  org: string
  system: string
  gravityWell: string
  region: string
  createdAt: string // ISO 8601 UTC
  status: SessionStatus
  scanCount: number
  batchesUploaded: number
  pendingScans: number
  clusterHistory: string[] // uuid4 stack (last = current cluster_id)
}

export interface Scan {
  captureId: string // uuid4
  sessionId: string // uuid4
  userId: string // uuid4
  userName: string
  org: string
  clusterId: string // uuid4
  timestamp: string // ISO 8601 UTC
  system: string
  gravityWell: string
  region: string // "none" for now
  place: string // "none" for now
  deposit: string
  depositConf: number // 1.0
  mass: number // whole, except deposits under 1 SCU (e.g. 12.34)
  massConf: number // 1.0
  resistance: number // int
  resistanceConf: number // 1.0
  instability: number
  instabilityConf: number // 1.0
  volume: number
  volumeConf: number // 1.0
  /** Where the ship was (the game's debug text, r_DisplayInfo); absent when it was not read */
  position?: ShipPosition | null
}

export interface Material {
  captureId: string // uuid4
  matIndex: number // 0-based
  type: string
  amount: number // percentage, 2 decimals
  quality: number // int
  materialVolume: number // calculated: volume * amount / 100
  minConfidence: number // 1.0
}

// Form-level types (before save, may be partial)
export interface MaterialFormRow {
  type: string
  amount: string
  quality: string
}

export interface ScanFormData {
  deposit: string
  region: string
  mass: string
  resistance: string
  instability: string
  volume: string
  materials: MaterialFormRow[]
}

export interface ValidationResult {
  valid: boolean
  errors: string[]
}
