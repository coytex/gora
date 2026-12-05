/**
 * Drizzle's migrator applies only a migration whose `when` is greater than the newest applied one. A `when` in the
 * future makes every migration generated before that moment look older than it, so it is silently skipped on any
 * database that already ran the future one. The journal must be strictly increasing and never ahead of the clock.
 */
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const journal = JSON.parse(readFileSync(join(process.cwd(), "drizzle/meta/_journal.json"), "utf8")) as { entries: { idx: number; when: number; tag: string }[] }

describe("drizzle journal", () => {
  it("has strictly increasing `when` values", () => {
    journal.entries.forEach((entry, i) => { if (i > 0) expect(entry.when, entry.tag).toBeGreaterThan(journal.entries[i - 1]!.when) })
  })
  it("has no `when` later than now", () => {
    for (const entry of journal.entries) expect(entry.when, `${entry.tag} is in the future`).toBeLessThanOrEqual(Date.now())
  })
})
