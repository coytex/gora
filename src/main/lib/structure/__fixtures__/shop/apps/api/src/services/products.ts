import { eq } from 'drizzle-orm'
import type { Db } from '../db/client'
import { products } from '../db/schema'

export async function listProducts(db: Db) {
  return db.select().from(products)
}

export async function getProduct(db: Db, id: string) {
  return db.query.products.findFirst({ where: eq(products.id, id) })
}

export async function createProduct(db: Db, input: { sku: string; name: string; price: number }) {
  const [row] = await db.insert(products).values(input).returning()
  return row
}

export async function updateProduct(db: Db, id: string, patch: { name?: string }) {
  const [row] = await db.update(products).set(patch).where(eq(products.id, id)).returning()
  return row
}

export async function deleteProduct(db: Db, id: string) {
  await db.delete(products).where(eq(products.id, id))
}
