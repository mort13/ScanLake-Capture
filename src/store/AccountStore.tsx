import { createContext, useContext, useState, useEffect, useCallback, type ReactNode } from 'react'
import { reconcile, type AccountStatus, type ReconcileResult } from './reconcile'
import * as AccountService from '../services/AccountService'
import type { AccountInfo } from '../types'

interface AccountState {
  account: AccountInfo | null // null = logged out (or login service unreachable)
  status: AccountStatus
  notice: string | null // e.g. the local ID is owned by another Discord account
  profileVersion: number // bumped whenever the local profile was changed from the account
}

// Shared across StrictMode's double-run effect so linking happens once per page load
let reconcilePromise: Promise<ReconcileResult> | null = null

interface AccountContextValue {
  state: AccountState
  login: () => void
  logout: () => Promise<void>
  unlink: () => Promise<void>
  pushProfile: (userName: string, org: string) => Promise<void>
  dismissNotice: () => void
}

const AccountContext = createContext<AccountContextValue | null>(null)

export function AccountProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AccountState>({
    account: null,
    status: 'loading',
    notice: null,
    profileVersion: 0,
  })

  useEffect(() => {
    let cancelled = false
    reconcilePromise ??= reconcile().catch((err): ReconcileResult => {
      console.warn('Account reconcile failed:', err)
      return { account: null, status: 'offline', notice: null, profileChanged: false }
    })
    reconcilePromise.then(result => {
      if (cancelled) return
      setState(s => ({
        account: result.account,
        status: result.status,
        notice: result.notice,
        profileVersion: result.profileChanged ? s.profileVersion + 1 : s.profileVersion,
      }))
    })
    return () => { cancelled = true }
  }, [])

  const login = useCallback(() => {
    window.location.href = AccountService.loginUrl()
  }, [])

  const logout = useCallback(async () => {
    await AccountService.logout()
    setState(s => ({ ...s, account: null, status: 'ready', notice: null }))
  }, [])

  const unlink = useCallback(async () => {
    await AccountService.unlink()
    setState(s => ({ ...s, account: null, status: 'ready', notice: null }))
  }, [])

  const pushProfile = useCallback(async (userName: string, org: string) => {
    const account = await AccountService.pushProfile(userName, org)
    setState(s => ({ ...s, account }))
  }, [])

  const dismissNotice = useCallback(() => {
    setState(s => ({ ...s, notice: null }))
  }, [])

  return (
    <AccountContext.Provider value={{
      state,
      login,
      logout,
      unlink,
      pushProfile,
      dismissNotice,
    }}>
      {children}
    </AccountContext.Provider>
  )
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAccount() {
  const ctx = useContext(AccountContext)
  if (!ctx) throw new Error('useAccount must be used within AccountProvider')
  return ctx
}
