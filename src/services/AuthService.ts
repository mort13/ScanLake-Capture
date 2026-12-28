import { UserStore } from '../store/UserStore'

const STORE_API_BASE = import.meta.env.VITE_STORE_API_BASE ?? 'https://scanlake-store.mo-55d.workers.dev'

let cachedToken: string | null = null
let tokenExpiresAt = 0

export async function getSessionToken(userId: string, sessionId: string): Promise<string> {
  if (cachedToken && tokenExpiresAt > Date.now() + 300_000) {
    return cachedToken
  }

  const res = await fetch(`${STORE_API_BASE}/api/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId, sessionId, idKey: UserStore.loadProfile().idKey }),
  })

  if (!res.ok) {
    throw new Error(await errorText(res))
  }

  const data = (await res.json()) as { token: string; expiresAt: string }
  cachedToken = data.token
  tokenExpiresAt = new Date(data.expiresAt).getTime()
  return cachedToken
}

/** The Store's own message when it sent one, e.g. that the ID needs a login. */
export async function errorText(res: Response): Promise<string> {
  try {
    const { error } = (await res.json()) as { error?: unknown }
    if (typeof error === 'string' && error) return error
  } catch {
    // Not JSON
  }
  return `The upload server answered ${res.status}`
}

export function clearToken(): void {
  cachedToken = null
  tokenExpiresAt = 0
}
