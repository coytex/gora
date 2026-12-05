/**
 * `.gora/checks.yaml`: the project's named checks (command, what feeds it, what it needs). Lives in git, so every
 * worktree of the project sees the same file. Validated with zod; unknown fields are ignored so the file can grow.
 */
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { parseYamlLite } from "./yaml-lite"
import { parseMemory } from "../server-resources/slots"
import { isValidGlob } from "./glob"

export const CHECKS_FILE = ".gora/checks.yaml"
export const MAX_CHECKS = 100
export const DEFAULT_TTL_HOURS = 72

const glob = z.string().min(1).max(200).refine(isValidGlob, "glob: unbalanced brace, too many alternatives or too long")
const envName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)

export const checkSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/, "id: letters, digits, . _ : -"),
  command: z.string().min(1).max(4_000),
  cwd: z.string().max(300).optional(),
  inputs: z.array(glob).max(100).default([]),
  /** Only the NAMES: values go into the fingerprint hashed and are never stored. */
  env: z.array(envName).max(100).default([]),
  images: z.array(z.string().min(1).max(200)).max(20).default([]),
  timeout: z.number().int().min(1).max(24 * 3600).default(900),
  /** `heavy: { mem: 4g }` or `heavy: true` takes a heavy slot (shared FIFO queue). */
  heavy: z.union([z.boolean(), z.object({ mem: z.union([z.string(), z.number()]).optional() })]).optional(),
  deps: z.enum(["auto", "none"]).default("none"),
  covers: z.array(glob).max(50).default([]),
  /** `tests`: the command takes test files in `{files}` and can be narrowed to the affected ones. */
  scope: z.enum(["all", "tests"]).default("all"),
  needs: z.array(z.string()).max(50).default([]),
  /** Side effects (deploys, migrations): never served from the cache, still deduplicated and logged. */
  noCache: z.boolean().default(false),
  retry: z.boolean().default(true),
  /** How long a pass may serve as a cache entry, in hours. Time- and network-dependent checks (dates, links, audits) should say so. */
  ttl: z.number().min(0).max(24 * 14).default(DEFAULT_TTL_HOURS),
  /** Reads the clock or the network: its pass is never reused (same as ttl: 0), failures still retry. */
  volatile: z.boolean().default(false),
})
export type CheckDef = z.infer<typeof checkSchema>

export const checksFileSchema = z.object({
  version: z.number().int().default(1),
  toolchain: z.array(z.string().max(200)).max(20).default([]),
  checks: z.array(checkSchema).max(MAX_CHECKS).default([]),
})
export type ChecksFile = z.infer<typeof checksFileSchema>

export interface LoadedChecks {
  file: ChecksFile
  path: string
  /** Problems found (an invalid check is skipped, the rest still work). */
  warnings: string[]
}

export function parseChecks(text: string): { file: ChecksFile; warnings: string[] } {
  const raw = parseYamlLite(text)
  const warnings: string[] = []
  const obj = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const rawChecks = Array.isArray(obj.checks) ? obj.checks.slice(0, MAX_CHECKS) : []
  const checks: CheckDef[] = []
  const seen = new Set<string>()
  for (const [index, item] of rawChecks.entries()) {
    const parsed = checkSchema.safeParse(item)
    if (!parsed.success) { warnings.push(`check #${index + 1}: ${parsed.error.issues[0]?.message ?? "invalid"} (${parsed.error.issues[0]?.path.join(".") ?? ""})`); continue }
    if (seen.has(parsed.data.id)) { warnings.push(`check ${parsed.data.id}: duplicate id, skipped`); continue }
    seen.add(parsed.data.id)
    checks.push(parsed.data)
  }
  const head = checksFileSchema.safeParse({ version: obj.version, toolchain: obj.toolchain, checks })
  if (!head.success) { warnings.push(`file: ${head.error.issues[0]?.message ?? "invalid"}`); return { file: { version: 1, toolchain: [], checks }, warnings } }
  return { file: head.data, warnings }
}

export function loadChecks(root: string): LoadedChecks | null {
  const path = join(root, CHECKS_FILE)
  if (!existsSync(path)) return null
  try {
    const { file, warnings } = parseChecks(readFileSync(path, "utf8"))
    return { file, path, warnings }
  } catch (error) {
    return { file: { version: 1, toolchain: [], checks: [] }, path, warnings: [`${CHECKS_FILE}: ${error instanceof Error ? error.message : String(error)}`] }
  }
}

/** Memory a heavy check needs (MB); null when the check is not heavy. */
/** Milliseconds a pass of this check may be served from the cache (0: never). */
export const ttlMsOf = (check: { ttl?: number; volatile?: boolean }): number => (check.volatile ? 0 : (check.ttl ?? DEFAULT_TTL_HOURS) * 3600_000)

export function heavyMemMb(check: Pick<CheckDef, "heavy">, fallback: number): number | null {
  if (!check.heavy) return null
  if (check.heavy === true) return fallback
  return check.heavy.mem === undefined ? fallback : (parseMemory(String(check.heavy.mem)) ?? fallback)
}
