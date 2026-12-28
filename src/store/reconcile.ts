import { IndexedDBCache } from './IndexedDBCache'
import { UserStore } from './UserStore'
import * as AccountService from '../services/AccountService'
import { clearToken } from '../services/AuthService'
import type { AccountInfo } from '../types'

export type AccountStatus = 'loading' | 'ready' | 'offline'

export interface ReconcileResult {
  account: AccountInfo | null
  status: AccountStatus
  notice: string | null
  profileChanged: boolean
}

/** A local ID is worth linking if the account has no primary yet, or if it has sessions on this device. */
async function isWorthLinking(me: AccountInfo, localId: string): Promise<boolean> {
  if (!me.primaryUserId) return true
  try {
    const sessions = await IndexedDBCache.getAllSessions()
    return sessions.some(s => s.userId === localId)
  } catch {
    return false
  }
}

/** Brings the local profile and the Discord account together, once per page load. */
export async function reconcile(): Promise<ReconcileResult> {
  let me: AccountInfo | null
  try {
    me = await AccountService.fetchMe()
  } catch (err) {
    // Offline or auth worker down: Capture keeps working with the local profile only
    console.warn('Login service unreachable:', err)
    return { account: null, status: 'offline', notice: null, profileChanged: false }
  }
  if (!me) {
    return { account: null, status: 'ready', notice: null, profileChanged: false }
  }

  let notice: string | null = null

  // 1. Link the local ID unless it is an unused fresh one
  const { userId: localId, idKey } = UserStore.loadProfile()
  let registeredId: string | null = null
  if (!me.userIds.includes(localId) && await isWorthLinking(me, localId)) {
    try {
      me = await AccountService.linkUserId(localId, idKey)
      registeredId = localId
    } catch (err) {
      if (err instanceof AccountService.UserIdConflictError) {
        notice = err.message
      } else {
        console.warn('Linking user ID failed:', err)
      }
    }
  }

  // 2. The primary ID always wins on this device; fill empty name/org from the account.
  // Re-read the profile so edits saved while the requests were in flight are kept.
  const profile = UserStore.loadProfile()
  const next = {
    ...profile,
    userId: me.primaryUserId ?? profile.userId,
    userName: profile.userName || me.profile.userName,
    org: profile.org || me.profile.org,
  }
  const profileChanged = next.userId !== profile.userId
    || next.userName !== profile.userName
    || next.org !== profile.org
  if (profileChanged) {
    UserStore.saveProfile(next)
    // The cached upload token belongs to the previous ID
    if (next.userId !== profile.userId) clearToken()
  }

  // 3. Let this browser upload under the primary ID: a linked ID takes registered devices only
  if (me.primaryUserId && me.primaryUserId !== registeredId) {
    try {
      me = await AccountService.linkUserId(me.primaryUserId, idKey)
    } catch (err) {
      console.warn('Registering this browser failed:', err)
      notice ??= 'This browser could not be registered for your User ID. Reload the page to try again; until then uploads may be refused.'
    }
  }

  // 4. The server's copy is empty: push the local values
  if ((!me.profile.userName && next.userName) || (!me.profile.org && next.org)) {
    try {
      me = await AccountService.pushProfile(next.userName, next.org)
    } catch (err) {
      console.warn('Profile sync failed:', err)
    }
  }

  return { account: me, status: 'ready', notice, profileChanged }
}
