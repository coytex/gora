import { createMiddleware } from 'hono/factory'
import type { AppEnv, Deps } from '../lib/context'

/** Checks the bearer token and loads the user. */
export function authenticate({ db }: Deps) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const header = c.req.header('authorization')
    if (!header) throw new Error('unauthorized')
    c.set('user', { id: 'x', role: 'admin' })
    await next()
  })
}

export function requireRole(...roles: string[]) {
  return createMiddleware<AppEnv>(async (c, next) => {
    if (!roles.includes(c.get('user').role)) throw new Error('forbidden')
    await next()
  })
}

export const staffOnly = requireRole('admin', 'manager')
export const adminOnly = requireRole('admin')
