import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountInfo } from '../src/types'

const LOCAL = '7d444840-9dc0-41d1-b245-5ffdce74fad2'
const PRIMARY = '0b5e3f9a-3c1d-4e2f-9a8b-7c6d5e4f3a2b'
const PROFILE = 'scanlake_user_profile'

let sessions: { userId: string }[]
vi.mock('../src/store/IndexedDBCache', () => ({ IndexedDBCache: { getAllSessions: async () => sessions } }))

type Call = { url: string; body: Record<string, unknown> }
let calls: Call[]
let answer: (path: string, body: Record<string, unknown>) => Response

beforeEach(() => {
  vi.resetModules() // the cached upload token
  const items = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => void items.set(k, v),
  })
  sessions = []
  calls = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : {}
    const path = new URL(url).pathname
    calls.push({ url: path, body })
    return answer(path, body)
  })
})

function storeProfile(profile: object) {
  localStorage.setItem(PROFILE, JSON.stringify({ userName: 'n', org: 'o', ...profile }))
}
const profile = () => JSON.parse(localStorage.getItem(PROFILE)!)

describe('the device key', () => {
  it('is made for a new profile and added to an old one, then kept', async () => {
    const { UserStore } = await import('../src/store/UserStore')
    expect(UserStore.loadProfile().idKey).toMatch(/^[A-Za-z0-9_-]{43}$/)

    storeProfile({ userId: LOCAL })
    const { idKey, userId } = UserStore.loadProfile()
    expect(userId).toBe(LOCAL)
    expect(idKey).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(UserStore.loadProfile().idKey).toBe(idKey)
    expect(profile().idKey).toBe(idKey)
  })
})

describe('uploading a batch', () => {
  const file = new ArrayBuffer(4)
  const payload = {
    userId: LOCAL, sessionId: 's', batchNumber: 1, isFinal: true,
    scansParquet: file, compositionsParquet: file, confidencesParquet: file,
  }
  const token = () => Response.json({ token: 't', expiresAt: new Date(Date.now() + 86_400_000).toISOString() })
  const upload = async () => (await import('../src/services/UploadService')).uploadBatch(payload)

  it('sends the key for the token and reports success', async () => {
    storeProfile({ userId: LOCAL, idKey: 'k' })
    answer = path => (path === '/api/session' ? token() : Response.json({ ok: true }))
    expect(await upload()).toBeNull()
    expect(calls[0]).toEqual({ url: '/api/session', body: { userId: LOCAL, sessionId: 's', idKey: 'k' } })
  })

  it('reports why the Store refused', async () => {
    const error = 'This ID belongs to a Discord account. Log in to upload.'
    answer = () => Response.json({ error, code: 'login_required' }, { status: 401 })
    expect(await upload()).toBe(error)
  })

  it('gets a new token once when the old one is refused', async () => {
    let uploads = 0
    answer = path => (path === '/api/session' ? token() : new Response('{}', { status: ++uploads === 1 ? 401 : 200 }))
    expect(await upload()).toBeNull()
    expect(calls.map(c => c.url)).toEqual(['/api/session', '/api/upload', '/api/session', '/api/upload'])
  })

  it('does not call a failed upload a success', async () => {
    answer = path => (path === '/api/session' ? token() : new Response('oops', { status: 500 }))
    expect(await upload()).toMatch(/500/)
    answer = () => { throw new TypeError('Failed to fetch') }
    expect(await upload()).toMatch(/cannot be reached/)
  })
})

describe('logging in', () => {
  const me = (primaryUserId: string | null, userIds: string[]): AccountInfo => ({
    discord: { id: '1', username: 'u', globalName: null, avatarUrl: null },
    primaryUserId, userIds, profile: { userName: 'n', org: 'o' },
  })
  const run = async () => (await import('../src/store/reconcile')).reconcile()
  const links = () => calls.filter(c => c.url === '/api/me/user-ids').map(c => c.body)

  beforeEach(() => storeProfile({ userId: LOCAL, idKey: 'k' }))

  it('links a first ID with the key, once', async () => {
    answer = path => Response.json(path === '/api/me' ? me(null, []) : me(LOCAL, [LOCAL]))
    expect((await run()).notice).toBeNull()
    expect(links()).toEqual([{ userId: LOCAL, idKey: 'k' }])
  })

  it('registers this browser for an ID linked earlier', async () => {
    answer = () => Response.json(me(LOCAL, [LOCAL]))
    await run()
    expect(links()).toEqual([{ userId: LOCAL, idKey: 'k' }])
  })

  it('switches to the ID used on another device and registers for it, keeping the key', async () => {
    answer = () => Response.json(me(PRIMARY, [PRIMARY]))
    await run()
    expect(links()).toEqual([{ userId: PRIMARY, idKey: 'k' }])
    expect(profile()).toMatchObject({ userId: PRIMARY, idKey: 'k' })
  })

  it('links a used local ID too', async () => {
    sessions = [{ userId: LOCAL }]
    answer = path => Response.json(me(PRIMARY, path === '/api/me' ? [PRIMARY] : [PRIMARY, LOCAL]))
    await run()
    expect(links().map(l => l.userId)).toEqual([LOCAL, PRIMARY])
  })

  it('says so when registering fails', async () => {
    answer = path => (path === '/api/me' ? Response.json(me(LOCAL, [LOCAL])) : new Response('', { status: 500 }))
    expect((await run()).notice).toMatch(/could not be registered/)
  })
})
