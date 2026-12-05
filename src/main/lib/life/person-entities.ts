/**
 * Dossier extras: a person's profile photo (an asset) and links from a person
 * to projects, chats, documents (space pages) and drive files.
 */
import { tm } from "../i18n"
import { canSeeChat, canSeeProject, type Viewer } from "../project-visibility"
import { and, desc, eq, inArray, isNull } from "drizzle-orm"
import { assetUrl, getAssetStore, type AssetStore } from "../assets/service"
import { PERSON_PHOTO_KIND, PERSON_PHOTO_OWNER } from "../assets/ids"
import { chats, diaryEntries, getDatabase, people, personEntityLinks, personInteractions, projects } from "../db"

type Db = ReturnType<typeof getDatabase>

export const PERSON_ENTITY_KINDS = ["project", "chat", "document", "file"] as const
export type PersonEntityKind = (typeof PERSON_ENTITY_KINDS)[number]

export interface PersonEntityLinkView {
  id: string
  personId: string
  kind: PersonEntityKind
  targetId: string
  /** Project/chat name, document title or file name; null when the target is gone. */
  label: string | null
  /** Space of a document (to open it). */
  spaceId: string | null
  missing: boolean
  note: string | null
  createdAt: number
}

export class PersonEntityError extends Error {
  constructor(readonly code: "NOT_FOUND" | "BAD_REQUEST", message: string) { super(message); this.name = "PersonEntityError" }
}

const PHOTO_MIME = /^image\/(png|jpeg|webp|gif|heic)$/
const MAX_PHOTO_BYTES = 10 * 1024 * 1024

export function photoUrlOf(assetId: string | null | undefined): string | null {
  return assetId ? assetUrl(assetId) : null
}

function linkHidden(viewer: Viewer, kind: string, targetId: string): boolean {
  try {
    if (kind === "project") return !canSeeProject(viewer, targetId)
    if (kind === "chat") return !canSeeChat(viewer, targetId)
    return false
  } catch {
    return true
  }
}

export function createPersonEntities(database: () => Db = getDatabase, store: () => AssetStore = getAssetStore) {
  const requirePerson = (personId: string) => {
    const person = database().select({ id: people.id, photoAssetId: people.photoAssetId }).from(people).where(eq(people.id, personId)).get()
    if (!person) throw new PersonEntityError("NOT_FOUND", tm("srvLife.people.notFound"))
    return person
  }

  function resolve(rows: Array<typeof personEntityLinks.$inferSelect>): PersonEntityLinkView[] {
    const db = database()
    const ids = (kind: string) => rows.filter((r) => r.kind === kind).map((r) => r.targetId)
    const projectNames = new Map(ids("project").length ? db.select({ id: projects.id, name: projects.name }).from(projects).where(inArray(projects.id, ids("project"))).all().map((p) => [p.id, p.name]) : [])
    const chatNames = new Map(ids("chat").length ? db.select({ id: chats.id, name: chats.name }).from(chats).where(and(inArray(chats.id, ids("chat")), isNull(chats.deletedAt))).all().map((c) => [c.id, c.name ?? tm("srvLife.people.chatFallback")]) : [])
    const docs = new Map(ids("document").length ? db.select({ id: diaryEntries.id, title: diaryEntries.title, spaceId: diaryEntries.spaceId }).from(diaryEntries)
      .where(and(inArray(diaryEntries.id, ids("document")), isNull(diaryEntries.deletedAt))).all().map((d) => [d.id, d]) : [])
    return rows.map((row) => {
      const kind = row.kind as PersonEntityKind
      const label = kind === "project" ? projectNames.get(row.targetId) ?? null
        : kind === "chat" ? chatNames.get(row.targetId) ?? null
          : kind === "document" ? docs.get(row.targetId)?.title ?? null
            : row.targetId.split("/").pop() || row.targetId
      return {
        id: row.id, personId: row.personId, kind, targetId: row.targetId, label,
        spaceId: kind === "document" ? docs.get(row.targetId)?.spaceId ?? null : null,
        missing: label === null, note: row.note, createdAt: row.createdAt.getTime(),
      }
    })
  }

  const api = {
    /** `viewer`: a non-owner never gets a link to a private project or one of its chats. */
    listLinks(personId: string, viewer?: Viewer): PersonEntityLinkView[] {
      requirePerson(personId)
      const rows = database().select().from(personEntityLinks).where(eq(personEntityLinks.personId, personId)).orderBy(desc(personEntityLinks.createdAt)).all()
      return resolve(viewer && !viewer.owner ? rows.filter((row) => !linkHidden(viewer, row.kind, row.targetId)) : rows)
    },

    /** Idempotent: linking the same target twice returns the existing link (note updated when given). */
    createLink(input: { personId: string; kind: PersonEntityKind; targetId: string; note?: string | null }, viewer?: Viewer): PersonEntityLinkView {
      requirePerson(input.personId)
      // A private project cannot be linked from the outside: it answers like a project that does not exist.
      if (viewer && !viewer.owner && linkHidden(viewer, input.kind, input.targetId.trim())) throw new PersonEntityError("NOT_FOUND", input.kind === "project" ? tm("srvLife.people.projectNotFound") : tm("srvLife.people.chatNotFound"))
      if (!PERSON_ENTITY_KINDS.includes(input.kind)) throw new PersonEntityError("BAD_REQUEST", "kind: project|chat|document|file")
      const targetId = input.targetId.trim()
      if (!targetId) throw new PersonEntityError("BAD_REQUEST", tm("srvLife.people.targetRequired"))
      const db = database()
      if (input.kind === "file" && (!/^(library|workspaces)\//.test(targetId) || targetId.split("/").some((p) => p === ".." || p === "")))
        throw new PersonEntityError("BAD_REQUEST", tm("srvLife.people.filePath"))
      const exists = input.kind === "project" ? db.select({ id: projects.id }).from(projects).where(eq(projects.id, targetId)).get()
        : input.kind === "chat" ? db.select({ id: chats.id }).from(chats).where(eq(chats.id, targetId)).get()
          : input.kind === "document" ? db.select({ id: diaryEntries.id }).from(diaryEntries).where(eq(diaryEntries.id, targetId)).get()
            : { id: targetId }
      if (!exists) throw new PersonEntityError("NOT_FOUND", input.kind === "project" ? tm("srvLife.people.projectNotFound") : input.kind === "chat" ? tm("srvLife.people.chatNotFound") : tm("srvLife.people.documentNotFound"))
      const row = db.insert(personEntityLinks).values({ personId: input.personId, kind: input.kind, targetId, note: input.note ?? null })
        .onConflictDoUpdate({ target: [personEntityLinks.personId, personEntityLinks.kind, personEntityLinks.targetId], set: input.note === undefined ? { kind: input.kind } : { note: input.note } })
        .returning().get()
      return resolve([row])[0]!
    },

    deleteLink(id: string): { deleted: boolean } {
      return { deleted: database().delete(personEntityLinks).where(eq(personEntityLinks.id, id)).run().changes > 0 }
    },

    /** Set or replace the photo from bytes (desktop/phone send a downscaled image). */
    async setPhotoFromBytes(input: { personId: string; data: Buffer; mime: string; name?: string }) {
      const person = requirePerson(input.personId)
      if (!PHOTO_MIME.test(input.mime)) throw new PersonEntityError("BAD_REQUEST", tm("srvLife.people.photoType"))
      if (!input.data.length || input.data.length > MAX_PHOTO_BYTES) throw new PersonEntityError("BAD_REQUEST", tm("srvLife.people.photoSize"))
      const ext = input.mime.split("/")[1]!.replace("jpeg", "jpg")
      const record = await store().createFromBuffer({ kind: PERSON_PHOTO_KIND, ownerType: PERSON_PHOTO_OWNER, ownerId: input.personId, name: input.name ?? `photo.${ext}`, mime: input.mime, data: input.data })
      return api.attachPhoto(person, record.id)
    },

    /** Set or replace the photo from a committed resumable upload (kind person-photo, owner = this person). */
    setPhotoFromUpload(input: { personId: string; uploadId: string }) {
      const person = requirePerson(input.personId)
      const record = store().get(input.uploadId)
      if (!record || record.deletedAt !== null) throw new PersonEntityError("NOT_FOUND", tm("srvLife.people.uploadNotFound"))
      if (record.kind !== PERSON_PHOTO_KIND || record.ownerType !== PERSON_PHOTO_OWNER || record.ownerId !== input.personId)
        throw new PersonEntityError("BAD_REQUEST", tm("srvLife.people.uploadNotOwned"))
      return api.attachPhoto(person, record.id)
    },

    attachPhoto(person: { id: string; photoAssetId: string | null }, assetId: string) {
      if (person.photoAssetId && person.photoAssetId !== assetId) { try { store().remove(person.photoAssetId) } catch { /* already gone */ } }
      database().update(people).set({ photoAssetId: assetId, updatedAt: new Date() }).where(eq(people.id, person.id)).run()
      return { personId: person.id, photoAssetId: assetId, photoUrl: photoUrlOf(assetId) }
    },

    removePhoto(personId: string) {
      const person = requirePerson(personId)
      if (person.photoAssetId) { try { store().remove(person.photoAssetId) } catch { /* already gone */ } }
      database().update(people).set({ photoAssetId: null, updatedAt: new Date() }).where(eq(people.id, personId)).run()
      return { personId, photoAssetId: null, photoUrl: null }
    },

    /** Last interaction (kind + date) per person, for `people.list`. */
    lastInteractions(): Map<string, { type: string; happenedAt: Date; summary: string }> {
      const result = new Map<string, { type: string; happenedAt: Date; summary: string }>()
      const rows = database().select({ personId: personInteractions.personId, type: personInteractions.type, happenedAt: personInteractions.happenedAt, summary: personInteractions.summary })
        .from(personInteractions).orderBy(desc(personInteractions.happenedAt), desc(personInteractions.createdAt)).all()
      for (const row of rows) if (!result.has(row.personId)) result.set(row.personId, { type: row.type, happenedAt: row.happenedAt, summary: row.summary })
      return result
    },
  }
  return api
}

export type PersonEntities = ReturnType<typeof createPersonEntities>
let shared: PersonEntities | null = null
export const getPersonEntities = () => (shared ??= createPersonEntities())
