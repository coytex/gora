import type { Db } from '../db/client'

export interface Deps {
  db: Db
  config: { TRUST_PROXY: boolean }
  rateLimit: (opts: { max: number }) => import('hono').MiddlewareHandler
}

export type AppEnv = { Variables: { user: { id: string; role: string } } }
