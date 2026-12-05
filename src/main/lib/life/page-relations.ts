import { eq } from "drizzle-orm"
import { getDatabase } from "../db"
import { contentSpaces, diaryEntries, spaceEntryMetadata } from "../db/schema"

// Kept separate from diary/library services so migration guards have no import cycle.
export function validatePageSpaceMove(entryIds: readonly string[], targetSpaceId: string) {
  const db = getDatabase(), target = db.select().from(contentSpaces).where(eq(contentSpaces.id, targetSpaceId)).get()
  if (!target || target.deletedAt) throw new Error("Space not found")
  const moving = new Set(entryIds)
  for (const relation of db.select().from(spaceEntryMetadata).all()) {
    if (!relation.parentEntryId || (!moving.has(relation.entryId) && !moving.has(relation.parentEntryId))) continue
    const child = db.select().from(diaryEntries).where(eq(diaryEntries.id, relation.entryId)).get()
    const parent = db.select().from(diaryEntries).where(eq(diaryEntries.id, relation.parentEntryId)).get()
    if (!child || !parent || child.deletedAt || parent.deletedAt) continue
    if ((moving.has(child.id) ? targetSpaceId : child.spaceId) !== (moving.has(parent.id) ? targetSpaceId : parent.spaceId)) {
      throw new Error("PAGE_SPACE_MISMATCH: move related pages together or detach their parent first")
    }
  }
}
export function reparentDeletedPageChildren(entryId: string) {
  const db = getDatabase(), page = db.select().from(diaryEntries).where(eq(diaryEntries.id, entryId)).get()
  if (!page || page.deletedAt) throw new Error("Page not found")
  const relation = db.select().from(spaceEntryMetadata).where(eq(spaceEntryMetadata.entryId, entryId)).get()
  const parent = relation?.parentEntryId ? db.select().from(diaryEntries).where(eq(diaryEntries.id, relation.parentEntryId)).get() : null
  const parentEntryId = parent && !parent.deletedAt && parent.spaceId === page.spaceId ? parent.id : null
  db.update(spaceEntryMetadata).set({ parentEntryId, updatedAt: new Date() }).where(eq(spaceEntryMetadata.parentEntryId, entryId)).run()
}
