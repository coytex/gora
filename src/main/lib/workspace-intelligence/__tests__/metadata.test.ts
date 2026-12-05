import { describe, expect, it } from "vitest"
import { existsSync, readFileSync } from "fs"
import { resolve } from "path"

type SnapshotTable = {
  columns: Record<string, { notNull: boolean; default?: unknown }>
  indexes: Record<string, unknown>
  foreignKeys: Record<string, unknown>
  checkConstraints: Record<string, unknown>
}

type Snapshot = {
  id: string
  prevId: string
  tables: Record<string, SnapshotTable>
}

const metadataDirectory = resolve(process.cwd(), "drizzle/meta")
const latestSnapshotPath = resolve(metadataDirectory, "0021_snapshot.json")

describe("Drizzle workspace-intelligence metadata", () => {
  it("has a latest snapshot aligned with the final people schema", () => {
    expect(existsSync(latestSnapshotPath), "0021 latest snapshot").toBe(true)
    const snapshot = JSON.parse(
      readFileSync(latestSnapshotPath, "utf8"),
    ) as Snapshot
    const previous = JSON.parse(
      readFileSync(resolve(metadataDirectory, "0014_snapshot.json"), "utf8"),
    ) as Snapshot

    expect(snapshot.prevId).toBe(previous.id)
    expect(snapshot.id).not.toBe(snapshot.prevId)
    expect(snapshot.tables.people.columns.profile).toEqual(
      expect.objectContaining({ notNull: true, default: "'{}'" }),
    )
    expect(snapshot.tables.people.columns.memory_node_id).toEqual(
      expect.objectContaining({ notNull: false }),
    )
  })

  it("captures all workspace tables, constraints, and latest indexes", () => {
    const snapshot = JSON.parse(
      readFileSync(latestSnapshotPath, "utf8"),
    ) as Snapshot

    expect(
      Object.keys(snapshot.tables)
        .filter((name) => name.startsWith("workspace_"))
        .sort(),
    ).toEqual([
      "workspace_activity",
      "workspace_extraction_jobs",
      "workspace_objects",
      "workspace_suggestions",
    ])
    expect(
      snapshot.tables.workspace_objects.columns.status.default,
    ).toBeUndefined()
    expect(
      snapshot.tables.workspace_objects.checkConstraints,
    ).toHaveProperty("workspace_objects_type_status_check")
    expect(
      snapshot.tables.workspace_suggestions.columns.source_excerpt.notNull,
    ).toBe(true)
    expect(
      snapshot.tables.workspace_suggestions.checkConstraints,
    ).toHaveProperty("workspace_suggestions_source_excerpt_check")
    expect(snapshot.tables.workspace_suggestions.indexes).toHaveProperty(
      "workspace_suggestions_target_object_idx",
    )
    expect(snapshot.tables.workspace_activity.indexes).toHaveProperty(
      "workspace_activity_suggestion_idx",
    )
  })
})
