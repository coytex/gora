import { lstat, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"

/**
 * The executor's NON-secret state in a plain file (mac-executor/state.json):
 * whether access is on, whether standing mode is on, and which server is paired
 * (id, label, fingerprint), plus when it was written.
 *
 * Why it exists: settings.bin / pairing.bin / identity.bin are encrypted with
 * safeStorage, and on macOS the first decrypt of a build asks the owner for the
 * Keychain («Gora Safe Storage»). The app is self-signed and re-signed on every
 * update, so that happens on the first launch of every build, and safeStorage is
 * synchronous on the main thread: until the owner answers, the whole app stands
 * still. Nothing at launch or on a server-connection change may therefore read
 * them. The window shows this file instead and the protected files are read only
 * when the owner acts (turns access on, pairs, restores access).
 *
 * Trust: this file only DEFERS a read and feeds the display. It never grants
 * anything: the authoritative values (access on, standing scopes and deadline,
 * the pairing and the private identity key) stay in the encrypted files and are
 * read from them on the owner's action. The one read without a click is the
 * launch-time restore of access that was on and paired: the owner turned it on
 * and expects it back after every restart, so `enabled` plus `paired` here make
 * the launch read the protected files AFTER the window is up (never on the
 * startup path). A marker file written around that read (lifecycle.ts,
 * restore-attempt.json) stops a repeat when the previous read never came back
 * (an unanswered Keychain prompt): then only the owner's click reads. Even when
 * the launch reads, nothing comes from this file: whether access is on, standing
 * mode, its scopes and the pairing are taken from the encrypted settings. A forged or stale plain file at worst
 * shows a wrong line; it is ignored when it cannot be parsed or when any
 * protected file changed after it was written (size or modification time).
 */
const pairedSchema = z.object({
  serverId: z.string().min(1).max(256), profileId: z.string().min(1).max(256),
  label: z.string().min(1).max(256), fingerprint: z.string().min(1).max(512),
}).strict()
const signatureSchema = z.string().regex(/^\d{1,16}:\d{1,20}(\.\d+)?$/).nullable()
const plainStateSchema = z.object({
  version: z.literal(1),
  enabled: z.boolean(),
  standing: z.boolean(),
  /** Standing mode was «Навсегда». Written only when true, so files of every other state keep the older shape. */
  forever: z.boolean().optional(),
  paired: pairedSchema.nullable(),
  updatedAt: z.number().int().nonnegative(),
  files: z.object({ settings: signatureSchema, pairing: signatureSchema, identity: signatureSchema }).strict(),
}).strict()

export type ExecutorPlainState = z.infer<typeof plainStateSchema>
export type ExecutorPlainSummary = Omit<ExecutorPlainState, "files" | "updatedAt">

export const PROTECTED_FILES = { settings: "settings.bin", pairing: "pairing.bin", identity: "identity.bin" } as const
const statePath = (directory: string) => join(directory, "state.json")
/** Written by builds up to 0.0.114; read by nothing now and removed on the next write. */
const OLD_HINT = "state-hint.json"

async function signature(path: string): Promise<string | null> {
  try { const info = await stat(path); return `${info.size}:${info.mtimeMs}` }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error }
}

export async function protectedFileSignatures(directory: string): Promise<ExecutorPlainState["files"]> {
  const [settings, pairing, identity] = await Promise.all([signature(join(directory, PROTECTED_FILES.settings)), signature(join(directory, PROTECTED_FILES.pairing)), signature(join(directory, PROTECTED_FILES.identity))])
  return { settings, pairing, identity }
}

/** True when any protected file is on disk (a stat only; never decrypts). Unreadable counts as present. */
export async function protectedFilesPresent(directory: string): Promise<boolean> {
  for (const name of Object.values(PROTECTED_FILES)) {
    try { await lstat(join(directory, name)); return true }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") return true }
  }
  return false
}

export async function writeExecutorPlainState(directory: string, summary: ExecutorPlainSummary, now = Date.now()): Promise<ExecutorPlainState> {
  const state: ExecutorPlainState = { ...summary, updatedAt: now, files: await protectedFileSignatures(directory) }
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const temporary = `${statePath(directory)}.${process.pid}.tmp`
  await writeFile(temporary, JSON.stringify(state), { mode: 0o600 })
  await rename(temporary, statePath(directory))
  await rm(join(directory, OLD_HINT), { force: true }).catch(() => {})
  return state
}

/**
 * The plain state to show at launch, or null for "unknown" (no file, unparsable,
 * or the protected files changed since it was written): the executor then
 * starts off and reads the protected files only when the owner acts.
 */
export async function readExecutorPlainState(directory: string): Promise<ExecutorPlainState | null> {
  try {
    const parsed = plainStateSchema.safeParse(JSON.parse(await readFile(statePath(directory), "utf8")))
    if (!parsed.success) return null
    const current = await protectedFileSignatures(directory), saved = parsed.data.files
    if (current.settings !== saved.settings || current.pairing !== saved.pairing || current.identity !== saved.identity) return null
    return parsed.data
  } catch { return null }
}
