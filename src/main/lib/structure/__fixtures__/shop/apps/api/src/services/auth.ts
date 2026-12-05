import { eq } from 'drizzle-orm'
import type { Db } from '../db/client'
import { users } from '../db/schema'

export async function findUser(db: Db, login: string) {
  const [user] = await db.select().from(users).where(eq(users.login, login))
  return user
}
