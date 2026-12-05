/**
 * Студия: storage. One row per generation in the profile database, so the history exists where the files do (the server) and
 * every device sees the same list. The JSON columns are the contract's own shapes; the provider job reference is kept apart
 * from `StudioGeneration` because the renderer never needs it (and it must not leave the server).
 */
import { and, desc, eq, gte, inArray, isNotNull, lt } from "drizzle-orm"
import { getDatabase } from "../db"
import { studioGenerations, type StudioGenerationRow } from "../db/schema"
import { withStudioParamsDefaults, type StudioError, type StudioGeneration, type StudioGenerationParams, type StudioKind, type StudioListInput, type StudioOutput, type StudioSource, type StudioStatus, type StudioTranscript } from "../../../shared/studio"
import type { StudioExternalRef } from "./adapters/types"

type Db = ReturnType<typeof getDatabase>

export interface NewGeneration {
  id: string
  /** Who asked; the owner in Студия when left out. */
  source?: StudioSource
  kind: StudioKind
  provider: StudioGeneration["provider"]
  model: string
  modelLabel: string
  prompt: string
  /** The audio fields may be left out: they are stored as null. */
  params: Pick<StudioGenerationParams, "aspectRatio" | "resolution" | "duration" | "count" | "audio" | "seed"> & Partial<StudioGenerationParams>
  inputAssetIds: string[]
  createdAt: number
}

export interface GenerationPatch {
  status?: StudioStatus
  error?: StudioError | null
  progress?: number | null
  outputs?: StudioOutput[]
  costUsd?: number | null
  costEstimated?: boolean
  transcript?: StudioTranscript | null
  ref?: StudioExternalRef | null
  favorite?: boolean
  startedAt?: number | null
  finishedAt?: number | null
}

export interface StoredGeneration {
  generation: StudioGeneration
  ref: StudioExternalRef | null
}

export interface SpendRow { provider: StudioGeneration["provider"]; costUsd: number; costEstimated: boolean; createdAt: number; source: StudioSource }

function parse<T>(json: string | null, fallback: T): T {
  if (!json) return fallback
  try {
    return JSON.parse(json) as T
  } catch {
    return fallback
  }
}

function toStored(row: StudioGenerationRow): StoredGeneration {
  return {
    ref: parse<StudioExternalRef | null>(row.externalRefJson, null),
    generation: {
      id: row.id,
      source: parseSource(row.sourceJson),
      kind: row.kind as StudioKind,
      provider: row.provider as StudioGeneration["provider"],
      model: row.model,
      modelLabel: row.modelLabel,
      prompt: row.prompt,
      params: withStudioParamsDefaults(parse<Partial<StudioGenerationParams>>(row.paramsJson, {})),
      inputAssetIds: parse<string[]>(row.inputAssetIdsJson, []),
      status: row.status as StudioStatus,
      error: parse<StudioError | null>(row.errorJson, null),
      progress: row.progress,
      outputs: parse<StudioOutput[]>(row.outputsJson, []),
      costUsd: row.costUsd,
      costEstimated: row.costEstimated,
      transcript: parse<StudioTranscript | null>(row.transcriptJson, null),
      favorite: row.favorite,
      createdAt: row.createdAt.getTime(),
      startedAt: row.startedAt?.getTime() ?? null,
      finishedAt: row.finishedAt?.getTime() ?? null,
    },
  }
}

const OWNER_SOURCE: StudioSource = { kind: "owner" }

/** What a list without `kinds` covers: the kinds every client since the first release can draw. */
export const LEGACY_KINDS: readonly StudioKind[] = ["image", "video"]

/** The stored source; anything unreadable counts as the owner's (rows from before the column existed are all the owner's). */
export function parseSource(json: string | null): StudioSource {
  const value = parse<Record<string, unknown> | null>(json, null)
  if (!value || value.kind !== "agent" || typeof value.chatId !== "string" || typeof value.subChatId !== "string") return OWNER_SOURCE
  return { kind: "agent", chatId: value.chatId, subChatId: value.subChatId, label: typeof value.label === "string" ? value.label : null }
}

const ms = (value: number | null): Date | null => (value === null ? null : new Date(value))

export interface StudioStore {
  insert(input: NewGeneration): void
  get(id: string): StoredGeneration | null
  update(id: string, patch: GenerationPatch): void
  remove(id: string): void
  /** Newest first. `limit + 1` rows come back at most, so the caller can tell whether a page follows. */
  list(input: Pick<StudioListInput, "kind" | "favorites" | "before" | "limit"> & { kinds?: StudioListInput["kinds"] }): StudioGeneration[]
  withStatus(...statuses: StudioStatus[]): StoredGeneration[]
  /** Rows that carry a cost, created since `since` (ms). */
  spendSince(since: number): SpendRow[]
}

export function createStudioStore(database: () => Db = getDatabase): StudioStore {
  return {
    insert(input) {
      database().insert(studioGenerations).values({
        id: input.id,
        sourceJson: input.source && input.source.kind === "agent" ? JSON.stringify(input.source) : null,
        kind: input.kind,
        provider: input.provider,
        model: input.model,
        modelLabel: input.modelLabel,
        prompt: input.prompt,
        paramsJson: JSON.stringify(withStudioParamsDefaults(input.params)),
        inputAssetIdsJson: JSON.stringify(input.inputAssetIds),
        status: "queued",
        createdAt: new Date(input.createdAt),
      }).run()
    },

    get(id) {
      const row = database().select().from(studioGenerations).where(eq(studioGenerations.id, id)).get()
      return row ? toStored(row) : null
    },

    update(id, patch) {
      const set: Partial<typeof studioGenerations.$inferInsert> = {}
      if (patch.status !== undefined) set.status = patch.status
      if (patch.error !== undefined) set.errorJson = patch.error === null ? null : JSON.stringify(patch.error)
      if (patch.progress !== undefined) set.progress = patch.progress
      if (patch.outputs !== undefined) set.outputsJson = JSON.stringify(patch.outputs)
      if (patch.costUsd !== undefined) set.costUsd = patch.costUsd
      if (patch.costEstimated !== undefined) set.costEstimated = patch.costEstimated
      if (patch.transcript !== undefined) set.transcriptJson = patch.transcript === null ? null : JSON.stringify(patch.transcript)
      if (patch.ref !== undefined) set.externalRefJson = patch.ref === null ? null : JSON.stringify(patch.ref)
      if (patch.favorite !== undefined) set.favorite = patch.favorite
      if (patch.startedAt !== undefined) set.startedAt = ms(patch.startedAt)
      if (patch.finishedAt !== undefined) set.finishedAt = ms(patch.finishedAt)
      if (Object.keys(set).length === 0) return
      database().update(studioGenerations).set(set).where(eq(studioGenerations.id, id)).run()
    },

    remove(id) {
      database().delete(studioGenerations).where(eq(studioGenerations.id, id)).run()
    },

    list({ kind, kinds, favorites, before, limit }) {
      // Legacy rule: "all" without `kinds` (an old client) is image and video only, so it never receives a row it cannot draw.
      const covered: readonly StudioKind[] = kinds ?? LEGACY_KINDS
      const where = [
        kind === "all" ? inArray(studioGenerations.kind, [...covered]) : eq(studioGenerations.kind, kind),
        favorites ? eq(studioGenerations.favorite, true) : undefined,
        before ? lt(studioGenerations.createdAt, new Date(before)) : undefined,
      ].filter((clause) => clause !== undefined)
      return database().select().from(studioGenerations).where(and(...where)).orderBy(desc(studioGenerations.createdAt)).limit(limit + 1).all().map((row) => toStored(row).generation)
    },

    withStatus(...statuses) {
      return database().select().from(studioGenerations).where(inArray(studioGenerations.status, statuses)).orderBy(studioGenerations.createdAt).all().map(toStored)
    },

    spendSince(since) {
      return database().select().from(studioGenerations)
        .where(and(isNotNull(studioGenerations.costUsd), gte(studioGenerations.createdAt, new Date(since)))).all()
        .map((row) => ({ provider: row.provider as SpendRow["provider"], costUsd: row.costUsd!, costEstimated: row.costEstimated, createdAt: row.createdAt.getTime(), source: parseSource(row.sourceJson) }))
    },
  }
}
