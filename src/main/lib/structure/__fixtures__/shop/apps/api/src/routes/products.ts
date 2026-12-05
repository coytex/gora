import { Hono } from 'hono'
import { IdSchema, ProductInputSchema, ProductPatchSchema } from '@shop/shared'
import type { AppEnv, Deps } from '../lib/context'
import { parseData, parseJson } from '../lib/validate'
import { adminOnly, staffOnly } from '../middleware/auth'
import { createProduct, deleteProduct, getProduct, listProducts, updateProduct } from '../services/products'

export function productRoutes({ db }: Deps) {
  const r = new Hono<AppEnv>()
  const idOf = (c: import('hono').Context) => parseData(IdSchema, c.req.param('id'))

  r.get('/products', async (c) => c.json(await listProducts(db)))
  r.get('/products/:id', async (c) => c.json(await getProduct(db, idOf(c))))
  r.post('/products', staffOnly, async (c) => c.json(await createProduct(db, await parseJson(c, ProductInputSchema)), 201))
  r.patch('/products/:id', staffOnly, async (c) =>
    c.json(await updateProduct(db, idOf(c), await parseJson(c, ProductPatchSchema))),
  )
  r.delete('/products/:id', adminOnly, async (c) => {
    await deleteProduct(db, idOf(c))
    return c.body(null, 204)
  })
  return r
}
