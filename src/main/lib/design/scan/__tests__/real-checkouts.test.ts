/**
 * Manual run of the scanner (read-only) on real checkouts: `REAL_SCAN="name=/abs/path,name2=/abs/path2" vitest run <this file>`.
 * Writes <REAL_SCAN_OUT>/<name>.json. Skipped when REAL_SCAN is not set, so it never runs in the suite.
 */
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { driftCounts } from "../../../../../shared/design-scan"
import { runDesignScan } from "../scan"
import { modelOf } from "./scan-helpers"

const targets = (process.env.REAL_SCAN ?? "").split(",").filter(Boolean).map((p) => p.split("=") as [string, string])
const out = process.env.REAL_SCAN_OUT ?? "/tmp"

describe.skipIf(targets.length === 0)("scanner on real checkouts (read-only)", () => {
  for (const [name, root] of targets) {
    it(`scans ${name}`, async () => {
      const started = Date.now()
      const { scan, facts } = await runDesignScan({ root, branch: null, designHash: "manual", endpoints: [], endpointsKnown: false, model: modelOf({}) })
      mkdirSync(out, { recursive: true })
      const summary = {
        name, ms: Date.now() - started, stacks: scan.stacks, coverage: scan.coverage,
        counts: { routes: scan.routes.length, tokens: scan.tokens.length, components: scan.components.length, rawFiles: scan.rawValues.length, bindings: scan.bindings.length, drift: driftCounts(scan) },
      }
      writeFileSync(join(out, `${name}.json`), JSON.stringify({ summary, routes: scan.routes, tokens: scan.tokens, components: scan.components, rawValues: scan.rawValues.slice(0, 60), bindings: scan.bindings.slice(0, 60), calls: facts.calls.slice(0, 80), states: facts.states }, null, 1))
      expect(scan.version).toBe(1)
    }, 60_000)
  }
})
