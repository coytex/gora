import { cpSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach } from "vitest"
import { parseDesignFile, type DesignFileKind, type DesignModel } from "../../../../../shared/design"
import { fixtureRoot } from "./fixtures"

const dirs: string[] = []
/** A throw-away copy of a fixture project, removed after the test. */
export function copyFixture(name: string): string {
  const d = mkdtempSync(join(tmpdir(), "scan-fixture-"))
  dirs.push(d)
  cpSync(fixtureRoot(name), d, { recursive: true })
  return d
}
export function cleanupCopies(): void {
  afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })
}

/** A model from entity objects, validated through the real parser (a typo in a test fixture fails loudly). */
export function modelOf(parts: { brand?: unknown; screens?: unknown[]; components?: unknown[] }): DesignModel {
  const read = <T,>(kind: DesignFileKind, value: unknown, label: string): T => {
    const r = parseDesignFile(kind, JSON.stringify(value))
    if (!r.ok) throw new Error(`${label}: ${JSON.stringify(r.issues)}`)
    return r.value as T
  }
  return {
    manifest: null,
    brand: parts.brand ? read("brand", parts.brand, "brand.json") : null,
    components: (parts.components ?? []).map((c, i) => read("component", c, `components/c${i}.json`)),
    screens: (parts.screens ?? []).map((s, i) => read("screen", s, `screens/web/s${i}.json`)),
    journeys: [],
  }
}
