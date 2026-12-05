import { Hono } from 'hono'
import { compress } from 'hono/compress'
import { cors } from 'hono/cors'
import type { AppEnv, Deps } from './lib/context'
import { authenticate } from './middleware/auth'
import { authRoutes, meRoutes } from './routes/auth'
import { orderRoutes } from './routes/orders'
import { productRoutes } from './routes/products'
import { settingsRoutes } from './routes/settings'
import { widgetRoutes } from './routes/widgets'
import { ping } from './services/cycle'

export const API_PREFIX = '/api/v1'

/** Root application; dependencies come from outside. */
export function createApp(base: Pick<Deps, 'db' | 'config'>) {
  const deps: Deps = { ...base, rateLimit: (opts) => opts as never }
  const app = new Hono()

  app.use('*', cors({ origin: '*' }))
  app.use('*', compress())

  app.get('/health', (c) => c.json({ status: 'ok' }))

  const v1 = new Hono<AppEnv>()
  v1.get('/health', (c) => {
    ping()
    return c.json({ status: 'ok' })
  })
  // Public routes (before authenticate).
  v1.route('/', authRoutes(deps))

  v1.use('*', authenticate(deps))
  v1.route('/', meRoutes(deps))
  v1.route('/', productRoutes(deps))
  v1.route('/', orderRoutes(deps))
  v1.route('/', widgetRoutes(deps))
  v1.route('/', settingsRoutes(deps))
  app.route(API_PREFIX, v1)

  app.notFound((c) => c.json({ error: 'not_found' }, 404))

  app.onError((err, c) => {
    console.error(err)
    return c.json({ error: 'internal' }, 500)
  })

  return app
}
