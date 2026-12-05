import { and, asc, desc, eq, inArray, or } from "drizzle-orm"
import { getDatabase } from "../db"
import {
  people,
  personBoardItems,
  personInteractions,
  personLinks,
  type PersonBoardItem,
  type PersonLink,
} from "../db/schema"
import {
  linkRelationToMemory,
  mergePersonProfile,
  normalizePersonLinkRelation,
  parsePersonProfile,
  primaryEmail,
  primaryPhone,
  seedProfileFromLegacy,
  stringifyPersonProfile,
  type PersonLinkRelation,
  type PersonProfile,
} from "../../../shared/person-profile"
import { findByPersonName } from "../../../shared/person-name"
import * as memoryGraph from "./memory-graph"

function parseTags(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed)
      ? parsed.filter((t): t is string => typeof t === "string")
      : []
  } catch {
    return []
  }
}

function profileSummaryLine(profile: PersonProfile): string {
  const bits: string[] = []
  if (profile.work?.title || profile.work?.company) {
    bits.push(
      [profile.work.title, profile.work.company].filter(Boolean).join(" @ "),
    )
  }
  if (profile.geography) bits.push(profile.geography)
  if (profile.birthday) bits.push(`b. ${profile.birthday}`)
  return bits.join(" · ")
}

export function getPerson(personId: string) {
  const db = getDatabase()
  return db.select().from(people).where(eq(people.id, personId)).get() ?? null
}

/** The stored person a name refers to: its name or an alias in any case form («Лианой» → Лианна). */
export function findPersonByName(name: string) {
  const rows = getDatabase().select().from(people).all()
  return findByPersonName(rows, name, (row) => [row.name, ...(parsePersonProfile(row.profile).aliases ?? [])])
}

export function decodePerson(row: NonNullable<ReturnType<typeof getPerson>>) {
  let profile = parsePersonProfile(row.profile)
  // Seed legacy email/phone into profile view without writing back yet
  profile = seedProfileFromLegacy({
    email: row.email,
    phone: row.phone,
    notes: row.notes,
    profile,
  })
  return {
    ...row,
    tags: parseTags(row.tags),
    profile,
  }
}

/**
 * Ensure a person has a linked memory_nodes row (kind=person) and people.memoryNodeId set.
 * Always refreshes title / content / meta from the CRM row (including profile).
 */
export function ensurePersonNode(personId: string) {
  const db = getDatabase()
  const person = getPerson(personId)
  if (!person) throw new Error("Person not found")

  const profile = seedProfileFromLegacy({
    email: person.email,
    phone: person.phone,
    notes: person.notes,
    profile: parsePersonProfile(person.profile),
  })
  const tags = parseTags(person.tags)
  const summary =
    profileSummaryLine(profile) ||
    (person.relationship
      ? `${person.relationship}${person.email ? ` · ${person.email}` : ""}`
      : null)

  const meta = {
    personId: person.id,
    relationship: person.relationship,
    email: primaryEmail(profile) ?? person.email,
    phone: primaryPhone(profile) ?? person.phone,
    profile,
  }

  if (person.memoryNodeId) {
    const existing = memoryGraph.getNode(person.memoryNodeId)
    if (existing) {
      return memoryGraph.upsertNode({
        id: existing.id,
        kind: "person",
        title: person.name,
        content: person.notes || profile.bio || existing.content || "",
        summary,
        tags: ["person", ...tags],
        importance: Math.min(5, Math.max(0, person.importance ?? 1)),
        meta,
      })
    }
  }

  const node = memoryGraph.upsertNode({
    id: person.memoryNodeId ?? undefined,
    kind: "person",
    title: person.name,
    content: person.notes || profile.bio || "",
    summary,
    tags: ["person", ...tags],
    importance: Math.min(5, Math.max(0, person.importance ?? 1)),
    meta,
  })

  db.update(people)
    .set({ memoryNodeId: node.id, updatedAt: new Date() })
    .where(eq(people.id, personId))
    .run()

  return node
}

/** Persist profile JSON + sync legacy email/phone columns. */
export function updatePersonProfile(
  personId: string,
  patch: Partial<PersonProfile>,
) {
  const db = getDatabase()
  const person = getPerson(personId)
  if (!person) throw new Error("Person not found")

  const current = parsePersonProfile(person.profile)
  const seeded = seedProfileFromLegacy({
    email: person.email,
    phone: person.phone,
    notes: person.notes,
    profile: current,
  })
  const next = mergePersonProfile(seeded, patch)
  const email = primaryEmail(next)
  const phone = primaryPhone(next)

  const updated = db
    .update(people)
    .set({
      profile: stringifyPersonProfile(next),
      email,
      phone,
      updatedAt: new Date(),
    })
    .where(eq(people.id, personId))
    .returning()
    .get()

  ensurePersonNode(personId)
  return updated ? decodePerson(updated) : null
}

export type PersonLinkView = PersonLink & {
  direction: "out" | "in"
  peerId: string
  peerName: string
  peerRelationship: string
}

export function listPersonLinks(personId: string): PersonLinkView[] {
  const db = getDatabase()
  const rows = db
    .select()
    .from(personLinks)
    .where(
      or(
        eq(personLinks.fromPersonId, personId),
        eq(personLinks.toPersonId, personId),
      ),
    )
    .orderBy(desc(personLinks.updatedAt))
    .all()

  const peerIds = [
    ...new Set(
      rows.map((row) =>
        row.fromPersonId === personId ? row.toPersonId : row.fromPersonId,
      ),
    ),
  ]
  const peers = new Map(
    (peerIds.length
      ? db
          .select({
            id: people.id,
            name: people.name,
            relationship: people.relationship,
          })
          .from(people)
          .where(inArray(people.id, peerIds))
          .all()
      : []
    ).map((peer) => [peer.id, peer]),
  )

  return rows.map((row) => {
    const outgoing = row.fromPersonId === personId
    const peerId = outgoing ? row.toPersonId : row.fromPersonId
    const peer = peers.get(peerId)
    return {
      ...row,
      direction: outgoing ? ("out" as const) : ("in" as const),
      peerId,
      peerName: peer?.name ?? "Unknown",
      peerRelationship: peer?.relationship ?? "other",
    }
  })
}

function syncLinkToMemoryGraph(link: PersonLink): string | null {
  try {
    const fromNode = ensurePersonNode(link.fromPersonId)
    const toNode = ensurePersonNode(link.toPersonId)
    const mapped = linkRelationToMemory(
      normalizePersonLinkRelation(link.relation),
    )
    const edge = memoryGraph.link({
      fromNodeId: fromNode.id,
      toNodeId: toNode.id,
      relation: mapped.relation,
      note: link.note?.trim() || mapped.note,
    })
    return edge.id
  } catch (err) {
    console.warn(
      "[people] memory sync failed",
      err instanceof Error ? err.message : err,
    )
    return null
  }
}

export function createPersonLink(input: {
  fromPersonId: string
  toPersonId: string
  relation?: PersonLinkRelation | string
  note?: string | null
}) {
  const db = getDatabase()
  if (input.fromPersonId === input.toPersonId) {
    throw new Error("Cannot link a person to themselves")
  }
  if (!getPerson(input.fromPersonId) || !getPerson(input.toPersonId)) {
    throw new Error("Person not found")
  }

  const relation = normalizePersonLinkRelation(input.relation)
  const existing = db
    .select()
    .from(personLinks)
    .where(
      and(
        eq(personLinks.fromPersonId, input.fromPersonId),
        eq(personLinks.toPersonId, input.toPersonId),
        eq(personLinks.relation, relation),
      ),
    )
    .get()

  if (existing) {
    const patch: Partial<PersonLink> & { updatedAt: Date } = {
      updatedAt: new Date(),
    }
    if (input.note !== undefined) patch.note = input.note
    const updated = db
      .update(personLinks)
      .set(patch)
      .where(eq(personLinks.id, existing.id))
      .returning()
      .get()!
    const edgeId = syncLinkToMemoryGraph(updated)
    if (edgeId && updated.memoryEdgeId !== edgeId) {
      return db
        .update(personLinks)
        .set({ memoryEdgeId: edgeId })
        .where(eq(personLinks.id, updated.id))
        .returning()
        .get()!
    }
    return updated
  }

  const created = db
    .insert(personLinks)
    .values({
      fromPersonId: input.fromPersonId,
      toPersonId: input.toPersonId,
      relation,
      note: input.note ?? null,
    })
    .returning()
    .get()

  const edgeId = syncLinkToMemoryGraph(created)
  if (edgeId) {
    return db
      .update(personLinks)
      .set({ memoryEdgeId: edgeId })
      .where(eq(personLinks.id, created.id))
      .returning()
      .get()!
  }
  return created
}

export function updatePersonLink(input: {
  id: string
  relation?: PersonLinkRelation | string
  note?: string | null
}) {
  const db = getDatabase()
  const existing = db
    .select()
    .from(personLinks)
    .where(eq(personLinks.id, input.id))
    .get()
  if (!existing) throw new Error("Link not found")

  // Drop old memory edge if relation changes
  if (
    input.relation !== undefined &&
    normalizePersonLinkRelation(input.relation) !== existing.relation &&
    existing.memoryEdgeId
  ) {
    try {
      memoryGraph.deleteEdge(existing.memoryEdgeId)
    } catch {
      /* edge already gone */
    }
  }

  const patch: Record<string, unknown> = { updatedAt: new Date() }
  if (input.relation !== undefined) {
    patch.relation = normalizePersonLinkRelation(input.relation)
  }
  if (input.note !== undefined) patch.note = input.note

  const updated = db
    .update(personLinks)
    .set(patch)
    .where(eq(personLinks.id, input.id))
    .returning()
    .get()!

  const edgeId = syncLinkToMemoryGraph(updated)
  if (edgeId) {
    return db
      .update(personLinks)
      .set({ memoryEdgeId: edgeId })
      .where(eq(personLinks.id, updated.id))
      .returning()
      .get()!
  }
  return updated
}

export function deletePersonLink(id: string) {
  const db = getDatabase()
  const existing = db
    .select()
    .from(personLinks)
    .where(eq(personLinks.id, id))
    .get()
  if (existing?.memoryEdgeId) {
    try {
      memoryGraph.deleteEdge(existing.memoryEdgeId)
    } catch {
      /* ignore */
    }
  }
  db.delete(personLinks).where(eq(personLinks.id, id)).run()
  return { success: true }
}

export function listBoardItems(personId: string) {
  const db = getDatabase()
  return db
    .select()
    .from(personBoardItems)
    .where(eq(personBoardItems.personId, personId))
    .orderBy(
      desc(personBoardItems.pinned),
      asc(personBoardItems.sortOrder),
      desc(personBoardItems.updatedAt),
    )
    .all()
}

export function createBoardItem(input: {
  personId: string
  type?: string
  title?: string
  body?: string
  memoryNodeId?: string | null
  posX?: number
  posY?: number
  sortOrder?: number
  color?: string | null
  pinned?: boolean
}) {
  const db = getDatabase()
  if (!getPerson(input.personId)) throw new Error("Person not found")
  ensurePersonNode(input.personId)

  return db
    .insert(personBoardItems)
    .values({
      personId: input.personId,
      type: input.type ?? "note",
      title: input.title ?? "",
      body: input.body ?? "",
      memoryNodeId: input.memoryNodeId ?? null,
      posX: input.posX ?? 0,
      posY: input.posY ?? 0,
      sortOrder: input.sortOrder ?? 0,
      color: input.color ?? null,
      pinned: input.pinned ? 1 : 0,
    })
    .returning()
    .get()
}

export function updateBoardItem(input: {
  id: string
  type?: string
  title?: string
  body?: string
  memoryNodeId?: string | null
  posX?: number
  posY?: number
  sortOrder?: number
  color?: string | null
  pinned?: boolean
}) {
  const db = getDatabase()
  const patch: Record<string, unknown> = { updatedAt: new Date() }
  if (input.type !== undefined) patch.type = input.type
  if (input.title !== undefined) patch.title = input.title
  if (input.body !== undefined) patch.body = input.body
  if (input.memoryNodeId !== undefined) patch.memoryNodeId = input.memoryNodeId
  if (input.posX !== undefined) patch.posX = input.posX
  if (input.posY !== undefined) patch.posY = input.posY
  if (input.sortOrder !== undefined) patch.sortOrder = input.sortOrder
  if (input.color !== undefined) patch.color = input.color
  if (input.pinned !== undefined) patch.pinned = input.pinned ? 1 : 0

  return db
    .update(personBoardItems)
    .set(patch)
    .where(eq(personBoardItems.id, input.id))
    .returning()
    .get()
}

export function deleteBoardItem(id: string) {
  const db = getDatabase()
  db.delete(personBoardItems).where(eq(personBoardItems.id, id)).run()
  return { success: true }
}

export function getBoardItem(id: string): PersonBoardItem | null {
  const db = getDatabase()
  return (
    db
      .select()
      .from(personBoardItems)
      .where(eq(personBoardItems.id, id))
      .get() ?? null
  )
}

/**
 * Aggregate person dossier: profile + links + memory neighborhood + board + interactions.
 */
export function listDossier(personId: string) {
  const db = getDatabase()
  const person = getPerson(personId)
  if (!person) throw new Error("Person not found")

  // One-time light backfill of profile from legacy columns / notes
  const seeded = seedProfileFromLegacy({
    email: person.email,
    phone: person.phone,
    notes: person.notes,
    profile: parsePersonProfile(person.profile),
  })
  const storedEmpty =
    !person.profile || person.profile === "{}" || person.profile === ""
  if (
    storedEmpty &&
    (seeded.emails?.length || seeded.phones?.length || seeded.socials?.length)
  ) {
    db.update(people)
      .set({
        profile: stringifyPersonProfile(seeded),
        email: primaryEmail(seeded) ?? person.email,
        phone: primaryPhone(seeded) ?? person.phone,
        updatedAt: new Date(),
      })
      .where(eq(people.id, personId))
      .run()
  }

  const memoryNode = ensurePersonNode(personId)
  // 1-hop only — dossier UI lists memory; optional graph stays compact.
  const neighborhood = memoryGraph.neighborhood({
    nodeId: memoryNode.id,
    depth: 1,
    limit: 40,
  })
  const board = listBoardItems(personId)
  const interactions = db
    .select()
    .from(personInteractions)
    .where(eq(personInteractions.personId, personId))
    .orderBy(desc(personInteractions.happenedAt))
    .limit(50)
    .all()
  const links = listPersonLinks(personId)

  const boardNodeIds = board
    .map((b) => b.memoryNodeId)
    .filter((id): id is string => !!id)
  const missing = boardNodeIds.filter(
    (id) => !neighborhood.nodes.some((n) => n.id === id),
  )
  const extraNodes = missing
    .map((id) => memoryGraph.getNode(id))
    .filter((n): n is NonNullable<typeof n> => !!n)

  const fresh = getPerson(personId)!
  const decoded = decodePerson(fresh)

  return {
    person: {
      ...decoded,
      memoryNodeId: memoryNode.id,
    },
    memoryNode,
    neighborhood: {
      ...neighborhood,
      nodes: [...neighborhood.nodes, ...extraNodes],
    },
    board,
    interactions,
    links,
  }
}

/** Link a board item (or freeform) to the person's memory node. */
export function linkBoardItemToPersonMemory(input: {
  personId: string
  boardItemId?: string
  memoryNodeId: string
  relation?: string
}) {
  const personNode = ensurePersonNode(input.personId)
  const edge = memoryGraph.link({
    fromNodeId: personNode.id,
    toNodeId: input.memoryNodeId,
    relation: input.relation ?? "mentions",
  })

  if (input.boardItemId) {
    updateBoardItem({
      id: input.boardItemId,
      memoryNodeId: input.memoryNodeId,
      type: "memory_ref",
    })
  }

  return edge
}

export function createFactOnPersonBoard(input: {
  personId: string
  title: string
  body?: string
  importance?: number
}) {
  const personNode = ensurePersonNode(input.personId)
  const fact = memoryGraph.upsertNode({
    kind: "fact",
    title: input.title,
    content: input.body ?? "",
    summary: (input.body ?? input.title).slice(0, 200),
    tags: ["person-fact"],
    importance: input.importance ?? 2,
    meta: { personId: input.personId },
  })
  memoryGraph.link({
    fromNodeId: personNode.id,
    toNodeId: fact.id,
    relation: "mentions",
  })
  const boardItem = createBoardItem({
    personId: input.personId,
    type: "fact",
    title: input.title,
    body: input.body ?? "",
    memoryNodeId: fact.id,
  })
  return { fact, boardItem }
}
