import { z } from "zod"
import { eq, desc, asc, lte, sql } from "drizzle-orm"
import { TRPCError } from "@trpc/server"
import { router, publicProcedure } from "../index"
import { getPersonEntities, PERSON_ENTITY_KINDS, PersonEntityError, photoUrlOf } from "../../life/person-entities"
import { getDatabase } from "../../db"
import { people, personInteractions } from "../../db/schema"
import * as dossier from "../../life/people-dossier"
import {
  normalizeRelationship,
  relationshipSchema,
} from "../../../../shared/person-relationship"
import {
  personLinkRelationSchema,
  personProfileSchema,
  stringifyPersonProfile,
} from "../../../../shared/person-profile"
import { tm } from "../../i18n"
import { viewerOf } from "../../project-visibility"

const boardTypeSchema = z.enum([
  "note",
  "fact",
  "task",
  "link",
  "media",
  "memory_ref",
])

const profilePatchSchema = personProfileSchema.partial()

function softFail<T>(fn: () => T, fallback: T): T {
  try {
    return fn()
  } catch (err) {
    console.warn("[people]", err instanceof Error ? err.message : err)
    return fallback
  }
}

function entityErrors<T>(operation: () => T): T {
  try {
    return operation()
  } catch (error) {
    if (error instanceof PersonEntityError) throw new TRPCError({ code: error.code, message: error.message })
    throw error
  }
}

export const peopleRouter = router({
  /** People with their photo URL and last interaction (kind + date). */
  list: publicProcedure.query(() => {
    const db = getDatabase()
    const rows = db
      .select()
      .from(people)
      .orderBy(
        sql`CASE WHEN ${people.nextFollowUpAt} IS NULL THEN 1 ELSE 0 END`,
        asc(people.nextFollowUpAt),
        desc(people.updatedAt),
      )
      .all()
    const last = softFail(() => getPersonEntities().lastInteractions(), new Map())
    return rows.map((person) => ({
      ...person,
      photoUrl: photoUrlOf(person.photoAssetId),
      lastInteraction: last.get(person.id) ?? null,
    }))
  }),

  get: publicProcedure
    .input(z.object({ id: z.string() }))
    .query(({ input }) => {
      return softFail(() => {
        const person = dossier.getPerson(input.id)
        return person ? dossier.decodePerson(person) : null
      }, null)
    }),

  create: publicProcedure
    .input(
      z.object({
        name: z.string().min(1),
        relationship: relationshipSchema.optional().default("other"),
        email: z.string().optional(),
        phone: z.string().optional(),
        notes: z.string().optional().default(""),
        profile: profilePatchSchema.optional(),
        tags: z.array(z.string()).optional().default([]),
        importance: z.number().int().min(1).max(3).optional().default(1),
        nextFollowUpAt: z.number().optional(),
      }),
    )
    .mutation(({ input }) => {
      const db = getDatabase()
      const profile = input.profile ?? {}
      if (input.email && !profile.emails?.length) {
        profile.emails = [{ value: input.email, label: "primary" }]
      }
      if (input.phone && !profile.phones?.length) {
        profile.phones = [{ value: input.phone, label: "primary" }]
      }

      const person = db
        .insert(people)
        .values({
          name: input.name,
          relationship: normalizeRelationship(input.relationship),
          email: input.email,
          phone: input.phone,
          notes: input.notes,
          profile: stringifyPersonProfile(profile),
          tags: JSON.stringify(input.tags),
          importance: input.importance,
          nextFollowUpAt:
            input.nextFollowUpAt !== undefined
              ? new Date(input.nextFollowUpAt)
              : undefined,
        })
        .returning()
        .get()

      softFail(() => dossier.ensurePersonNode(person.id), null)
      const fresh = dossier.getPerson(person.id)
      return fresh ? dossier.decodePerson(fresh) : person
    }),

  update: publicProcedure
    .input(
      z.object({
        id: z.string(),
        name: z.string().optional(),
        relationship: relationshipSchema.optional(),
        email: z.string().nullable().optional(),
        phone: z.string().nullable().optional(),
        notes: z.string().optional(),
        profile: profilePatchSchema.optional(),
        tags: z.array(z.string()).optional(),
        importance: z.number().int().min(1).max(3).optional(),
        lastContactAt: z.number().nullable().optional(),
        nextFollowUpAt: z.number().nullable().optional(),
      }),
    )
    .mutation(({ input }) => {
      const db = getDatabase()
      const { id, tags, lastContactAt, nextFollowUpAt, profile, ...rest } =
        input
      const patch: Record<string, unknown> = { updatedAt: new Date() }

      if (rest.name !== undefined) patch.name = rest.name
      if (rest.relationship !== undefined) {
        patch.relationship = normalizeRelationship(rest.relationship)
      }
      if (rest.email !== undefined) patch.email = rest.email
      if (rest.phone !== undefined) patch.phone = rest.phone
      if (rest.notes !== undefined) patch.notes = rest.notes
      if (rest.importance !== undefined) patch.importance = rest.importance
      if (tags !== undefined) patch.tags = JSON.stringify(tags)
      if (lastContactAt !== undefined) {
        patch.lastContactAt =
          lastContactAt === null ? null : new Date(lastContactAt)
      }
      if (nextFollowUpAt !== undefined) {
        patch.nextFollowUpAt =
          nextFollowUpAt === null ? null : new Date(nextFollowUpAt)
      }

      if (Object.keys(patch).length > 1) {
        db.update(people).set(patch).where(eq(people.id, id)).run()
      }

      if (profile !== undefined) {
        return dossier.updatePersonProfile(id, profile)
      }

      const updated = dossier.getPerson(id)
      if (updated) {
        softFail(() => dossier.ensurePersonNode(id), null)
        return dossier.decodePerson(updated)
      }
      return null
    }),

  updateProfile: publicProcedure
    .input(
      z.object({
        personId: z.string(),
        profile: profilePatchSchema,
      }),
    )
    .mutation(({ input }) =>
      dossier.updatePersonProfile(input.personId, input.profile),
    ),

  delete: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(({ input }) => {
      const db = getDatabase()
      db.delete(people).where(eq(people.id, input.id)).run()
      return { success: true }
    }),

  followUpsDue: publicProcedure.query(() => {
    const db = getDatabase()
    const now = new Date()
    return db
      .select()
      .from(people)
      .where(lte(people.nextFollowUpAt, now))
      .orderBy(asc(people.nextFollowUpAt))
      .all()
  }),

  interactionsList: publicProcedure
    .input(z.object({ personId: z.string() }))
    .query(({ input }) => {
      const db = getDatabase()
      return db
        .select()
        .from(personInteractions)
        .where(eq(personInteractions.personId, input.personId))
        .orderBy(desc(personInteractions.happenedAt))
        .all()
    }),

  interactionAdd: publicProcedure
    .input(
      z.object({
        personId: z.string(),
        type: z.string().optional().default("note"),
        summary: z.string().min(1),
        happenedAt: z.number().optional(),
      }),
    )
    .mutation(({ input }) => {
      const db = getDatabase()
      const happenedAt =
        input.happenedAt !== undefined
          ? new Date(input.happenedAt)
          : new Date()

      const interaction = db
        .insert(personInteractions)
        .values({
          personId: input.personId,
          type: input.type,
          summary: input.summary,
          happenedAt,
        })
        .returning()
        .get()

      db.update(people)
        .set({ lastContactAt: happenedAt, updatedAt: new Date() })
        .where(eq(people.id, input.personId))
        .run()

      return interaction
    }),

  interactionDelete: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(({ input }) => {
      const db = getDatabase()
      db.delete(personInteractions)
        .where(eq(personInteractions.id, input.id))
        .run()
      return { success: true }
    }),

  /** Edit a logged interaction (kind, text, when). */
  interactionUpdate: publicProcedure
    .input(
      z.object({
        id: z.string(),
        type: z.string().trim().min(1).max(40).optional(),
        summary: z.string().trim().max(10_000).refine((value) => value.length >= 1, () => ({ message: tm("srvConnection.people.summaryRequired") })).optional(),
        happenedAt: z.number().optional(),
      }),
    )
    .mutation(({ input }) => {
      const db = getDatabase()
      const current = db.select().from(personInteractions).where(eq(personInteractions.id, input.id)).get()
      if (!current) throw new TRPCError({ code: "NOT_FOUND", message: tm("srvConnection.people.notFound") })
      if (input.happenedAt !== undefined && !Number.isFinite(input.happenedAt)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: tm("srvConnection.people.badDate") })
      }
      const patch: Partial<typeof personInteractions.$inferInsert> = {}
      if (input.type !== undefined) patch.type = input.type
      if (input.summary !== undefined) patch.summary = input.summary
      if (input.happenedAt !== undefined) patch.happenedAt = new Date(input.happenedAt)
      if (!Object.keys(patch).length) return current
      return db.update(personInteractions).set(patch).where(eq(personInteractions.id, input.id)).returning().get()
    }),

  // ── Dossier + board ──────────────────────────────────────────────

  getDossier: publicProcedure
    .input(z.object({ personId: z.string() }))
    .query(({ input, ctx }) => {
      return softFail(() => {
        const result = dossier.listDossier(input.personId)
        return {
          ...result,
          person: { ...result.person, photoUrl: photoUrlOf(result.person.photoAssetId) },
          entityLinks: softFail(() => getPersonEntities().listLinks(input.personId, viewerOf(ctx)), []),
        }
      }, null)
    }),

  // ── Photo ────────────────────────────────────────────────────────

  /** Set/replace the profile photo: image bytes (base64, ≤10 MB) or a committed upload (kind person-photo, owner person). */
  photoSet: publicProcedure
    .input(z.union([
      z.object({ personId: z.string(), dataBase64: z.string().max(14 * 1024 * 1024), mime: z.string().max(50), name: z.string().max(200).optional() }),
      z.object({ personId: z.string(), uploadId: z.string().max(64) }),
    ]))
    .mutation(async ({ input }) => {
      try {
        return "uploadId" in input
          ? getPersonEntities().setPhotoFromUpload(input)
          : await getPersonEntities().setPhotoFromBytes({ personId: input.personId, data: Buffer.from(input.dataBase64, "base64"), mime: input.mime, name: input.name })
      } catch (error) {
        if (error instanceof PersonEntityError) throw new TRPCError({ code: error.code, message: error.message })
        throw error
      }
    }),
  photoRemove: publicProcedure
    .input(z.object({ personId: z.string() }))
    .mutation(({ input }) => entityErrors(() => getPersonEntities().removePhoto(input.personId))),

  // ── Links to projects, chats, documents and files ───────────────

  entityLinksList: publicProcedure
    .input(z.object({ personId: z.string() }))
    .query(({ input, ctx }) => entityErrors(() => getPersonEntities().listLinks(input.personId, viewerOf(ctx)))),
  entityLinkCreate: publicProcedure
    .input(z.object({ personId: z.string(), kind: z.enum(PERSON_ENTITY_KINDS), targetId: z.string().min(1).max(4096), note: z.string().max(2000).nullable().optional() }))
    .mutation(({ input, ctx }) => entityErrors(() => getPersonEntities().createLink(input, viewerOf(ctx)))),
  entityLinkDelete: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(({ input }) => entityErrors(() => getPersonEntities().deleteLink(input.id))),

  ensureNode: publicProcedure
    .input(z.object({ personId: z.string() }))
    .mutation(({ input }) => {
      return softFail(() => dossier.ensurePersonNode(input.personId), null)
    }),

  // ── Person↔person network ────────────────────────────────────────

  linksList: publicProcedure
    .input(z.object({ personId: z.string() }))
    .query(({ input }) => {
      return softFail(() => dossier.listPersonLinks(input.personId), [])
    }),

  linkCreate: publicProcedure
    .input(
      z.object({
        fromPersonId: z.string(),
        toPersonId: z.string(),
        relation: personLinkRelationSchema.optional().default("other"),
        note: z.string().nullable().optional(),
      }),
    )
    .mutation(({ input }) => dossier.createPersonLink(input)),

  linkUpdate: publicProcedure
    .input(
      z.object({
        id: z.string(),
        relation: personLinkRelationSchema.optional(),
        note: z.string().nullable().optional(),
      }),
    )
    .mutation(({ input }) => dossier.updatePersonLink(input)),

  linkDelete: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(({ input }) => dossier.deletePersonLink(input.id)),

  boardList: publicProcedure
    .input(z.object({ personId: z.string() }))
    .query(({ input }) => {
      return softFail(() => dossier.listBoardItems(input.personId), [])
    }),

  boardCreate: publicProcedure
    .input(
      z.object({
        personId: z.string(),
        type: boardTypeSchema.or(z.string()).optional().default("note"),
        title: z.string().optional().default(""),
        body: z.string().optional().default(""),
        memoryNodeId: z.string().nullable().optional(),
        posX: z.number().optional(),
        posY: z.number().optional(),
        sortOrder: z.number().optional(),
        color: z.string().nullable().optional(),
        pinned: z.boolean().optional(),
      }),
    )
    .mutation(({ input }) => dossier.createBoardItem(input)),

  boardUpdate: publicProcedure
    .input(
      z.object({
        id: z.string(),
        type: boardTypeSchema.or(z.string()).optional(),
        title: z.string().optional(),
        body: z.string().optional(),
        memoryNodeId: z.string().nullable().optional(),
        posX: z.number().optional(),
        posY: z.number().optional(),
        sortOrder: z.number().optional(),
        color: z.string().nullable().optional(),
        pinned: z.boolean().optional(),
      }),
    )
    .mutation(({ input }) => dossier.updateBoardItem(input)),

  boardDelete: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(({ input }) => dossier.deleteBoardItem(input.id)),

  createFact: publicProcedure
    .input(
      z.object({
        personId: z.string(),
        title: z.string().min(1),
        body: z.string().optional(),
        importance: z.number().int().min(0).max(5).optional(),
      }),
    )
    .mutation(({ input }) => dossier.createFactOnPersonBoard(input)),

  boardLinkMemory: publicProcedure
    .input(
      z.object({
        personId: z.string(),
        boardItemId: z.string().optional(),
        memoryNodeId: z.string(),
        relation: z.string().optional(),
      }),
    )
    .mutation(({ input }) => dossier.linkBoardItemToPersonMemory(input)),
})
