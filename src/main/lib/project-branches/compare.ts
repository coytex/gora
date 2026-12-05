/** Compares two structure snapshots by what they hold: the actions and tables one has that the other lacks, and those that changed. */
import { baseKey, type CodeItem, type CodeSnapshot } from "../../../shared/structure"
import type { StructureDelta } from "../../../shared/project-branches"
import { compareDetails } from "../structure/merge"

function byBaseKey(snapshot: CodeSnapshot, kind: "endpoint" | "table"): Map<string, CodeItem> {
  const out = new Map<string, CodeItem>()
  for (const item of snapshot.items) {
    if (item.kind !== kind) continue
    const key = baseKey(item.key)
    if (!out.has(key)) out.set(key, item)
  }
  return out
}

function delta(base: Map<string, CodeItem>, other: Map<string, CodeItem>, kind: "endpoint" | "table"): StructureDelta {
  let added = 0
  let removed = 0
  let changed = 0
  for (const [key, item] of other) {
    const was = base.get(key)
    if (!was) added++
    else if (compareDetails(kind, was.details, item.details).length > 0 || (was.summary ?? "") !== (item.summary ?? "")) changed++
  }
  for (const key of base.keys()) if (!other.has(key)) removed++
  return { added, removed, changed }
}

/** What `branch` has compared with `main`: added = in the branch only, removed = in main only. */
export function diffSnapshots(main: CodeSnapshot, branch: CodeSnapshot): { endpoints: StructureDelta; tables: StructureDelta } {
  return {
    endpoints: delta(byBaseKey(main, "endpoint"), byBaseKey(branch, "endpoint"), "endpoint"),
    tables: delta(byBaseKey(main, "table"), byBaseKey(branch, "table"), "table"),
  }
}
