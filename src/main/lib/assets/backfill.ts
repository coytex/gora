/**
 * One-time conversion of pre-S15 file references into asset rows (plan §7).
 *
 * Runs right after migrations open the profile database (`initDatabase`):
 *   - diary attachments whose `url` is `file://…`,
 *   - `space_sources.local_path` without an `asset_id`,
 *   - `projects.icon_path` without an `icon_asset_id`.
 *
 * A file that physically lives inside the profile root is *moved* (rename on
 * the same volume) into `${assetsRoot}/<kind>/<id>/<safeName>` and the
 * reference becomes `gora-asset://<id>`. A file outside the profile is never
 * copied silently: it gets an asset row with `external_path` (the desktop's
 * protocol handler still streams it locally; a server answers 404 for it).
 * A missing file is left untouched and logged. Every original value is kept
 * in `asset_backfill_log`, and the hub_runtime flag `assets:backfill_v1` is
 * set once a run finishes without failures, so the pass is idempotent (a
 * reference that is already `gora-asset://` is never touched again).
 *
 * Works on any better-sqlite3-compatible handle (the desktop's local file,
 * the "server only" connection, node:sqlite in tests). Never imports electron.
 */
import { existsSync, mkdirSync, renameSync, statSync, copyFileSync, unlinkSync, rmSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { assetRelativePath, isInsideRootSync, isRegularFileSync } from "./confine"
import { mimeFromName } from "./mime"
import { assetUrl, createAssetId, DIARY_ATTACHMENT_KIND, parseAssetUrl, PROJECT_ICON_KIND, SPACE_SOURCE_KIND } from "./ids"
import { kv } from "../db/kv"

export { DIARY_ATTACHMENT_KIND, PROJECT_ICON_KIND, SPACE_SOURCE_KIND }
export const ASSET_BACKFILL_FLAG = "assets:backfill_v1"

export interface BackfillStatement {
  run(...params: unknown[]): unknown
  get(...params: unknown[]): unknown
  all(...params: unknown[]): unknown[]
}

/** The subset of better-sqlite3 / node:sqlite the backfill needs. */
export interface BackfillSqlite {
  prepare(sql: string): BackfillStatement
  exec(sql: string): unknown
}

export interface AssetBackfillOptions {
  sqlite: BackfillSqlite
  /** Files inside this directory are managed by Gora and may be moved. */
  profileRoot: string
  /** `${paths.data}/assets`. */
  assetsRoot: string
  now?: () => number
  log?: (message: string) => void
}

export interface AssetBackfillSummary {
  /** False when the flag was already set. */
  ran: boolean
  converted: number
  external: number
  missing: number
  failed: number
}

type Outcome = "converted" | "external" | "missing" | "skipped"

function tableExists(sqlite: BackfillSqlite, table: string): boolean {
  return Boolean(sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table))
}

function columnExists(sqlite: BackfillSqlite, table: string, column: string): boolean {
  const rows = sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
  return rows.some((row) => row.name === column)
}

function moveIntoAssets(source: string, destination: string): void {
  mkdirSync(dirname(destination), { recursive: true })
  try {
    renameSync(source, destination)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error
    const tmp = `${destination}.tmp`
    copyFileSync(source, tmp)
    renameSync(tmp, destination)
    unlinkSync(source)
  }
}

/** A file reference as the old code stored it: `file://` URL or absolute path. */
function toAbsolutePath(value: string): string | null {
  try {
    if (/^file:/i.test(value)) return fileURLToPath(value)
  } catch {
    return null
  }
  return value.startsWith("/") ? value : null
}

interface Conversion {
  assetId: string
  outcome: Exclude<Outcome, "skipped">
  /** New absolute location of the bytes (managed) or the untouched external path. */
  path: string | null
}

class Backfill {
  private readonly sqlite: BackfillSqlite
  private readonly profileRoot: string
  private readonly assetsRoot: string
  private readonly now: () => number
  private readonly log: (message: string) => void
  readonly summary: AssetBackfillSummary = { ran: true, converted: 0, external: 0, missing: 0, failed: 0 }

  constructor(options: AssetBackfillOptions) {
    this.sqlite = options.sqlite
    this.profileRoot = options.profileRoot
    this.assetsRoot = options.assetsRoot
    this.now = options.now ?? Date.now
    this.log = options.log ?? ((message) => console.log(message))
  }

  private insertAsset(input: {
    id: string
    kind: string
    ownerType: string
    ownerId: string
    name: string
    mime: string
    size: number
    relativePath: string | null
    externalPath: string | null
  }): void {
    this.sqlite
      .prepare(
        "INSERT INTO assets (id, kind, owner_type, owner_id, name, mime, size, sha256, relative_path, external_path, created_at, deleted_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, NULL)",
      )
      .run(input.id, input.kind, input.ownerType, input.ownerId, input.name, input.mime, input.size, input.relativePath, input.externalPath, this.now())
  }

  private logRow(input: {
    assetId: string | null
    table: string
    sourceId: string
    field: string
    original: string
    outcome: Outcome
  }): void {
    this.sqlite
      .prepare(
        "INSERT INTO asset_backfill_log (asset_id, source_table, source_id, source_field, original_value, outcome, created_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(input.assetId, input.table, input.sourceId, input.field, input.original, input.outcome, this.now())
  }

  /**
   * Convert one legacy reference. Runs the file move *before* the database
   * statements and moves the file back when they fail, so a crash never
   * leaves a row pointing at bytes that are gone.
   */
  private convert(input: {
    kind: string
    ownerType: string
    ownerId: string
    /** Row id written to the log (entry, source or project id). */
    sourceId: string
    reference: string
    name: string | null
    mime: string | null
    table: string
    field: string
    apply: (conversion: Conversion) => void
  }): Conversion | null {
    const path = toAbsolutePath(input.reference)
    if (!path) {
      this.logRow({ assetId: null, table: input.table, sourceId: input.sourceId, field: input.field, original: input.reference, outcome: "skipped" })
      return null
    }
    if (!isRegularFileSync(path)) {
      this.summary.missing += 1
      this.logRow({ assetId: null, table: input.table, sourceId: input.sourceId, field: input.field, original: input.reference, outcome: "missing" })
      return null
    }
    const assetId = createAssetId()
    const name = input.name?.trim() || basename(path)
    const size = statSync(path).size
    const mime = mimeFromName(name, input.mime)

    if (!isInsideRootSync(this.profileRoot, path)) {
      const conversion: Conversion = { assetId, outcome: "external", path }
      this.sqlite.exec("BEGIN")
      try {
        this.insertAsset({ id: assetId, kind: input.kind, ownerType: input.ownerType, ownerId: input.ownerId, name, mime, size, relativePath: null, externalPath: path })
        this.logRow({ assetId, table: input.table, sourceId: input.sourceId, field: input.field, original: input.reference, outcome: "external" })
        input.apply(conversion)
        this.sqlite.exec("COMMIT")
      } catch (error) {
        this.sqlite.exec("ROLLBACK")
        throw error
      }
      this.summary.external += 1
      return conversion
    }

    const relativePath = assetRelativePath(input.kind, assetId, name)
    const destination = join(this.assetsRoot, ...relativePath.split("/"))
    moveIntoAssets(path, destination)
    const conversion: Conversion = { assetId, outcome: "converted", path: destination }
    this.sqlite.exec("BEGIN")
    try {
      this.insertAsset({ id: assetId, kind: input.kind, ownerType: input.ownerType, ownerId: input.ownerId, name, mime, size, relativePath, externalPath: null })
      this.logRow({ assetId, table: input.table, sourceId: input.sourceId, field: input.field, original: input.reference, outcome: "converted" })
      input.apply(conversion)
      this.sqlite.exec("COMMIT")
    } catch (error) {
      this.sqlite.exec("ROLLBACK")
      try {
        moveIntoAssets(destination, path)
        rmSync(dirname(destination), { recursive: true, force: true })
      } catch {
        // the bytes stay in the assets directory; the log row was rolled back with the rest
      }
      throw error
    }
    this.summary.converted += 1
    return conversion
  }

  private guarded(what: string, fn: () => void): void {
    try {
      fn()
    } catch (error) {
      this.summary.failed += 1
      this.log(`[assets] backfill of ${what} failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  diaryAttachments(): void {
    if (!tableExists(this.sqlite, "diary_entries")) return
    const rows = this.sqlite
      .prepare("SELECT id, attachments FROM diary_entries WHERE attachments LIKE '%file:%'")
      .all() as Array<{ id: string; attachments: string | null }>
    for (const row of rows) {
      this.guarded(`diary entry ${row.id}`, () => {
        let attachments: unknown
        try {
          attachments = JSON.parse(row.attachments ?? "[]")
        } catch {
          return
        }
        if (!Array.isArray(attachments)) return
        for (const attachment of attachments as Array<Record<string, unknown>>) {
          if (!attachment || typeof attachment !== "object") continue
          const url = attachment.url
          if (typeof url !== "string" || !/^file:/i.test(url) || parseAssetUrl(url)) continue
          this.convert({
            kind: DIARY_ATTACHMENT_KIND,
            ownerType: "diary-entry",
            ownerId: row.id,
            sourceId: row.id,
            reference: url,
            name: typeof attachment.name === "string" ? attachment.name : null,
            mime: null,
            table: "diary_entries",
            field: "attachments.url",
            apply: ({ assetId }) => {
              attachment.url = assetUrl(assetId)
              this.sqlite
                .prepare("UPDATE diary_entries SET attachments = ? WHERE id = ?")
                .run(JSON.stringify(attachments), row.id)
            },
          })
        }
      })
    }
  }

  spaceSources(): void {
    if (!tableExists(this.sqlite, "space_sources") || !columnExists(this.sqlite, "space_sources", "asset_id")) return
    const rows = this.sqlite
      .prepare("SELECT id, space_id, name, mime_type, local_path FROM space_sources WHERE local_path IS NOT NULL AND asset_id IS NULL")
      .all() as Array<{ id: string; space_id: string; name: string; mime_type: string | null; local_path: string }>
    for (const row of rows) {
      this.guarded(`space source ${row.id}`, () => {
        this.convert({
          kind: SPACE_SOURCE_KIND,
          ownerType: "space",
          ownerId: row.space_id,
          sourceId: row.id,
          reference: row.local_path,
          name: row.name,
          mime: row.mime_type,
          table: "space_sources",
          field: "local_path",
          apply: ({ assetId, path }) => {
            this.sqlite
              .prepare("UPDATE space_sources SET asset_id = ?, local_path = ? WHERE id = ?")
              .run(assetId, path, row.id)
          },
        })
      })
    }
  }

  projectIcons(): void {
    if (!tableExists(this.sqlite, "projects") || !columnExists(this.sqlite, "projects", "icon_asset_id")) return
    const rows = this.sqlite
      .prepare("SELECT id, icon_path FROM projects WHERE icon_path IS NOT NULL AND icon_asset_id IS NULL")
      .all() as Array<{ id: string; icon_path: string }>
    for (const row of rows) {
      this.guarded(`project icon ${row.id}`, () => {
        this.convert({
          kind: PROJECT_ICON_KIND,
          ownerType: "project",
          ownerId: row.id,
          sourceId: row.id,
          reference: row.icon_path,
          name: null,
          mime: null,
          table: "projects",
          field: "icon_path",
          apply: ({ assetId, path }) => {
            this.sqlite
              .prepare("UPDATE projects SET icon_asset_id = ?, icon_path = ? WHERE id = ?")
              .run(assetId, path, row.id)
          },
        })
      })
    }
  }
}

/** True when the one-time pass has completed on this database. */
export function isAssetBackfillDone(sqlite: BackfillSqlite): boolean {
  if (!tableExists(sqlite, "hub_runtime")) return false
  return kv.get(ASSET_BACKFILL_FLAG, sqlite) !== null
}

export function runAssetBackfill(options: AssetBackfillOptions): AssetBackfillSummary {
  const { sqlite } = options
  if (!tableExists(sqlite, "assets") || !tableExists(sqlite, "asset_backfill_log")) {
    return { ran: false, converted: 0, external: 0, missing: 0, failed: 0 }
  }
  if (isAssetBackfillDone(sqlite)) return { ran: false, converted: 0, external: 0, missing: 0, failed: 0 }
  if (!existsSync(options.profileRoot)) return { ran: false, converted: 0, external: 0, missing: 0, failed: 0 }

  const backfill = new Backfill(options)
  backfill.diaryAttachments()
  backfill.spaceSources()
  backfill.projectIcons()
  const { summary } = backfill
  const log = options.log ?? ((message) => console.log(message))
  if (summary.failed === 0 && tableExists(sqlite, "hub_runtime")) {
    kv.setJson(ASSET_BACKFILL_FLAG, { ...summary, at: (options.now ?? Date.now)() }, sqlite)
  }
  if (summary.converted || summary.external || summary.missing || summary.failed) {
    log(
      `[assets] backfill: ${summary.converted} moved into assets, ${summary.external} external references, ` +
        `${summary.missing} missing files, ${summary.failed} failed${summary.failed ? " (will retry next start)" : ""}`,
    )
  }
  return summary
}
