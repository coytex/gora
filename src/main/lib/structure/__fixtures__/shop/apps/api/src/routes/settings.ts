import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { ThemeSchema } from '@shop/shared'
import type { AppEnv, Deps } from '../lib/context'

export function settingsRoutes(deps: Deps) {
  const r = new Hono<AppEnv>()
  r.put('/settings/theme', zValidator('json', ThemeSchema), (c) => c.json(c.req.valid('json')))
  return r
}
