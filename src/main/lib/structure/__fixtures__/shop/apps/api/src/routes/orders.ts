import { Hono } from 'hono'
import {
  IdSchema,
  OrderListQuerySchema,
  OrderStatusChangeRequestSchema,
  OrderSubmitRequestSchema,
} from '@shop/shared'
import type { AppEnv, Deps } from '../lib/context'
import { parseData, parseJson, parseQuery } from '../lib/validate'
import { staffOnly } from '../middleware/auth'
import { changeOrderStatus, getOrder, listOrders, reserveOrder, submitOrder } from '../services/orders'

export function orderRoutes({ db }: Deps) {
  const r = new Hono<AppEnv>()
  const idOf = (c: import('hono').Context) => parseData(IdSchema, c.req.param('id'))

  r.get('/orders', async (c) => c.json(await listOrders(db, c.get('user'), parseQuery(c, OrderListQuerySchema))))
  r.get('/orders/:id', async (c) => c.json(await getOrder(db, c.get('user'), idOf(c))))

  // Idempotent by id: 201 created, 200 repeat.
  r.post('/orders', async (c) => {
    const body = await parseJson(c, OrderSubmitRequestSchema)
    const result = await submitOrder(db, c.get('user'), body)
    return c.json(result, result.created ? 201 : 200)
  })

  r.post('/orders/:id/status', async (c) => {
    const { status } = await parseJson(c, OrderStatusChangeRequestSchema)
    return c.json(await changeOrderStatus(db, c.get('user'), idOf(c), status))
  })
  r.post('/orders/:id/reserve', staffOnly, async (c) => c.json(await reserveOrder(db, c.get('user'), idOf(c))))
  return r
}
