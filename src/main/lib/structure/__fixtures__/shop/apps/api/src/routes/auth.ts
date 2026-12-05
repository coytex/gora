import { Hono } from 'hono'
import { LoginRequestSchema, RefreshRequestSchema } from '@shop/shared'
import type { AppEnv, Deps } from '../lib/context'
import { parseJson } from '../lib/validate'
import { findUser } from '../services/auth'

/** Public routes: sign in, refresh and revoke a token. */
export function authRoutes(deps: Deps) {
  const { db } = deps
  const r = new Hono<AppEnv>()

  const perCredential = deps.rateLimit({ max: 5 })
  const perIp = deps.rateLimit({ max: 50 })

  r.post('/auth/login', perIp, perCredential, async (c) => {
    const { login } = await parseJson(c, LoginRequestSchema)
    const user = await findUser(db, login)
    return c.json({ user })
  })

  r.post('/auth/refresh', perIp, async (c) => {
    const { refreshToken } = await parseJson(c, RefreshRequestSchema)
    return c.json({ refreshToken })
  })

  r.post('/auth/logout', async (c) => {
    await parseJson(c, RefreshRequestSchema)
    return c.body(null, 204)
  })

  return r
}

/** GET /me, after authenticate. */
export function meRoutes({ db }: Deps) {
  const r = new Hono<AppEnv>()
  r.get('/me', async (c) => c.json(c.get('user')))
  return r
}
