import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi'
import type { AppEnv, Deps } from '../lib/context'

const WidgetParams = z.object({ id: z.string() })
const WidgetSchema = z.object({ id: z.string(), label: z.string() })

const getWidget = createRoute({
  method: 'get',
  path: '/widgets/{id}',
  request: { params: WidgetParams },
  responses: {
    200: { description: 'The widget', content: { 'application/json': { schema: WidgetSchema } } },
    404: { description: 'Not found' },
  },
})

export function widgetRoutes(deps: Deps) {
  const r = new OpenAPIHono<AppEnv>()
  r.openapi(getWidget, (c) => {
    const { id } = c.req.valid('param')
    return c.json({ id, label: 'widget' }, 200)
  })
  return r
}
