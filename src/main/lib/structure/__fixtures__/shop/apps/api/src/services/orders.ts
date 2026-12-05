import { eq, inArray } from 'drizzle-orm'
import type { Db } from '../db/client'
import { orderItems, orders, products } from '../db/schema'
import { chargeCard } from './payments'

export async function listOrders(db: Db, user: { id: string }, query: { status?: string }) {
  return db.select().from(orders).where(eq(orders.customerId, user.id))
}

export async function getOrder(db: Db, user: { id: string }, id: string) {
  const [order] = await db.select().from(orders).where(eq(orders.id, id))
  return order
}

export async function submitOrder(db: Db, user: { id: string }, body: { id: string; items: { productId: string; quantity: number }[] }) {
  const result = await db.transaction(async (tx) => {
    const found = await tx.select().from(products).where(inArray(products.id, body.items.map((i) => i.productId)))
    await tx.insert(orders).values({ id: body.id, number: found.length, status: 'new', customerId: user.id })
    await tx.insert(orderItems).values(body.items.map((i) => ({ orderId: body.id, productId: i.productId, quantity: i.quantity })))
    return { created: true }
  })
  await chargeCard(body.id)
  return result
}

export async function changeOrderStatus(db: Db, user: { id: string }, id: string, status: string) {
  await db.update(orders).set({ status: status as 'new' }).where(eq(orders.id, id))
  return { id, status }
}

export async function reserveOrder(db: Db, user: { id: string }, id: string) {
  await db.update(orders).set({ status: 'confirmed' }).where(eq(orders.id, id))
  return { id }
}
