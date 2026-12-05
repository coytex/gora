import { createHash, randomBytes } from "node:crypto"
import { execFile } from "node:child_process"
import * as fs from "node:fs/promises"
import { readFileSync } from "node:fs"
import { arch, platform } from "node:os"
import { basename, dirname, join } from "node:path"
import { MAX_FILE_READ_BYTES, type CommandEnvelope } from "../../../shared/executor-protocol"
import { tm } from "../i18n"
import type { EffectiveScope } from "./delegation"
import { FilesCapability, type FilesResult } from "./capabilities/files"

/**
 * «Проверить работу с файлами»: the REAL FilesCapability code paths run against a scratch folder of the app's own data directory
 * with a synthetic grant rooted there (never anywhere else), on this Mac's volume. It needs no server and no agent, changes nothing
 * of the owner's files and removes its scratch folder afterwards. Volume-specific behaviour (letter case, NFC/NFD, hard links) is
 * reported as an observed fact; a check fails only when the executor does something it must not.
 */
export interface SelfTestRow { id: string; title: string; ok: boolean; detail: string }
export interface SelfTestFact { label: string; value: string }
export interface SelfTestReport {
  rows: SelfTestRow[]
  facts: SelfTestFact[]
  passed: number
  failed: number
  /** The scratch folder is gone again. */
  cleaned: boolean
  finishedAt: number
  /** The whole report as plain text, for «Скопировать отчёт». */
  text: string
}
export interface FilesSelfTestOptions {
  /** The app's own data directory: the scratch folder is created inside it and nowhere else. */
  dataDirectory: string
  /** The Finder Trash (`shell.trashItem`). Without it the trash checks fail with «no Trash». */
  trashItem?: (path: string) => Promise<void>
  /** Translator (default: the app's current language). */
  t?: (key: string, params?: Record<string, string | number>) => string
}

type T = NonNullable<FilesSelfTestOptions["t"]>
const sha = (data: Buffer | string): string => createHash("sha256").update(data).digest("hex")
const b64 = (text: string | Buffer): string => Buffer.from(text).toString("base64url")
const octal = (mode: number): string => (mode & 0o7777).toString(8).padStart(4, "0")
const BIG = MAX_FILE_READ_BYTES
const SCRATCH_NAME = /^selftest-[0-9a-f]{16}$/
const code = (result: FilesResult): string => (result.ok ? "ok" : result.code)

class CheckFailed extends Error {}
const must = (condition: unknown, message: string): void => { if (!condition) throw new CheckFailed(message) }

interface Context {
  t: T
  root: string
  outside: string
  trashed: string[]
  hasTrash: boolean
  run: (op: string, args: Record<string, unknown>, scope?: "files.rw" | "computer.full") => Promise<FilesResult>
  write: (path: string, text: string | Buffer, extra?: Record<string, unknown>) => Promise<FilesResult>
  read: (path: string, length?: number) => Promise<FilesResult>
}
type CheckBody = (context: Context) => Promise<string>
interface CheckDefinition { id: string; body: CheckBody }

const exists = async (path: string): Promise<boolean> => fs.lstat(path).then(() => true, () => false)
async function modeOf(path: string): Promise<number> { return (await fs.stat(path)).mode & 0o777 }
const same = async (path: string, text: string | Buffer): Promise<boolean> => (await fs.readFile(path)).equals(Buffer.from(text))

/** Names left behind by the executor's own staging (`.gora-write-*.tmp`) anywhere below `directory`. */
async function leftovers(directory: string): Promise<string[]> {
  const found: string[] = []
  const walk = async (current: string): Promise<void> => {
    for (const entry of await fs.readdir(current, { withFileTypes: true }).catch(() => [])) {
      if (entry.name.startsWith(".gora-write-")) found.push(entry.name)
      else if (entry.isDirectory()) await walk(join(current, entry.name))
    }
  }
  await walk(directory)
  return found
}

// i18n-ignore: a test file name with letters whose Unicode form matters (not interface text)
const NFC = "Чёрный-й"
const checks = (): CheckDefinition[] => [
  ...[0o644, 0o755].map((mode): CheckDefinition => ({
    id: mode === 0o644 ? "replace0644" : "replace0755",
    body: async ({ t, root, write }) => {
      const path = join(root, `replace-${octal(mode)}.txt`)
      await fs.writeFile(path, "before")
      await fs.chmod(path, mode)
      const result = await write(path, "after, longer", { ifMatchSha256: sha("before") })
      must(result.ok, t("srvConnection.macExecutorLocal.selfTest.detail.refused", { code: code(result) }))
      must(await same(path, "after, longer"), t("srvConnection.macExecutorLocal.selfTest.detail.wrongBytes"))
      const now = await modeOf(path)
      must(now === mode, t("srvConnection.macExecutorLocal.selfTest.detail.modeChanged", { was: octal(mode), now: octal(now) }))
      return t("srvConnection.macExecutorLocal.selfTest.detail.modeKept", { mode: octal(now) })
    },
  })),
  {
    id: "replaceWrongHash",
    body: async ({ t, root, write }) => {
      const path = join(root, "wrong-hash.txt")
      await fs.writeFile(path, "owner text")
      const result = await write(path, "agent text", { ifMatchSha256: sha("something else") })
      must(!result.ok && result.code === "CONFLICT", t("srvConnection.macExecutorLocal.selfTest.detail.notRefused", { code: code(result) }))
      must(await same(path, "owner text"), t("srvConnection.macExecutorLocal.selfTest.detail.changed"))
      return t("srvConnection.macExecutorLocal.selfTest.detail.refusedUnchanged", { code: "CONFLICT" })
    },
  },
  {
    id: "createOnly",
    body: async ({ t, root, write }) => {
      const path = join(root, "created.txt")
      const first = await write(path, "whole file", { createOnly: true, mode: 0o644 })
      must(first.ok, t("srvConnection.macExecutorLocal.selfTest.detail.refused", { code: code(first) }))
      must(await same(path, "whole file"), t("srvConnection.macExecutorLocal.selfTest.detail.wrongBytes"))
      const second = await write(path, "second", { createOnly: true })
      must(!second.ok && second.code === "CONFLICT", t("srvConnection.macExecutorLocal.selfTest.detail.notRefused", { code: code(second) }))
      must(await same(path, "whole file"), t("srvConnection.macExecutorLocal.selfTest.detail.changed"))
      return t("srvConnection.macExecutorLocal.selfTest.detail.created", { mode: octal(await modeOf(path)) })
    },
  },
  ...[["createCaseVariant", "Case-Sensitive.txt", "case-sensitive.txt"], ["createNormVariant", `${NFC}.txt`.normalize("NFC"), `${NFC}.txt`.normalize("NFD")]].map(([id, stored, asked]): CheckDefinition => ({
    id: id as string,
    body: async ({ t, root, write }) => {
      const path = join(root, stored as string)
      await fs.writeFile(path, "original")
      const result = await write(join(root, asked as string), "another", { createOnly: true })
      if (result.ok) {
        // A different name on this volume: both files exist, the first one is untouched
        must(await same(path, "original"), t("srvConnection.macExecutorLocal.selfTest.detail.changed"))
        return t("srvConnection.macExecutorLocal.selfTest.detail.volumeDistinct")
      }
      must(result.code === "CONFLICT", t("srvConnection.macExecutorLocal.selfTest.detail.notRefused", { code: result.code }))
      must(await same(path, "original"), t("srvConnection.macExecutorLocal.selfTest.detail.changed"))
      return t("srvConnection.macExecutorLocal.selfTest.detail.volumeSame")
    },
  })),
  {
    id: "trashMatch",
    body: async ({ t, root, run, trashed, hasTrash }) => {
      must(hasTrash, t("srvConnection.macExecutorLocal.selfTest.detail.noTrash"))
      const path = join(root, "to-trash.txt")
      await fs.writeFile(path, "bye")
      const result = await run("files.trash", { path, ifMatchSha256: sha("bye") })
      must(result.ok, t("srvConnection.macExecutorLocal.selfTest.detail.refused", { code: code(result) }))
      must(!(await exists(path)) && trashed.includes(path), t("srvConnection.macExecutorLocal.selfTest.detail.notMoved"))
      return t("srvConnection.macExecutorLocal.selfTest.detail.trashed")
    },
  },
  {
    id: "trashWrongHash",
    body: async ({ t, root, run, trashed, hasTrash }) => {
      must(hasTrash, t("srvConnection.macExecutorLocal.selfTest.detail.noTrash"))
      const path = join(root, "keep-me.txt")
      await fs.writeFile(path, "mine")
      const before = trashed.length
      const result = await run("files.trash", { path, ifMatchSha256: sha("not mine") })
      must(!result.ok && result.code === "CONFLICT", t("srvConnection.macExecutorLocal.selfTest.detail.notRefused", { code: code(result) }))
      must((await same(path, "mine")) && trashed.length === before, t("srvConnection.macExecutorLocal.selfTest.detail.changed"))
      return t("srvConnection.macExecutorLocal.selfTest.detail.trashRefused", { code: "CONFLICT" })
    },
  },
  {
    id: "linkOutside",
    body: async ({ t, root, outside, run, write }) => {
      const targetFile = join(outside, "secret.txt")
      await fs.writeFile(targetFile, "private")
      const link = join(root, "link-out")
      await fs.symlink(targetFile, link)
      const folder = join(outside, "secret-dir")
      await fs.mkdir(folder)
      const folderLink = join(root, "dir-out")
      await fs.symlink(folder, folderLink)
      const results = await Promise.all([
        run("files.stat", { path: link }), run("files.read", { path: link, offset: 0, length: 7 }), write(link, "agent", {}),
        run("files.trash", { path: link, ifMatchSha256: sha("private") }), run("files.stat", { path: folderLink }),
        write(join(folderLink, "new.txt"), "agent", { createOnly: true }),
      ])
      const allowed = results.filter(result => result.ok).length
      must(await same(targetFile, "private") && !(await exists(join(folder, "new.txt"))), t("srvConnection.macExecutorLocal.selfTest.detail.changed"))
      must(allowed === 0, t("srvConnection.macExecutorLocal.selfTest.detail.linkAllowed", { count: allowed }))
      return t("srvConnection.macExecutorLocal.selfTest.detail.linkRefused", { code: code(results[0] as FilesResult) })
    },
  },
  {
    // An ordinary call follows a link whose real place stays inside the granted folder (node_modules, ~/.nvm/current, aliased projects)
    id: "linkInside",
    body: async ({ t, root, run, write, read }) => {
      const targetFile = join(root, "real.txt")
      await fs.writeFile(targetFile, "inside")
      await fs.symlink(targetFile, join(root, "link-in"))
      const folder = join(root, "real-dir")
      await fs.mkdir(folder)
      await fs.symlink(folder, join(root, "dir-in"))
      const results = await Promise.all([
        run("files.stat", { path: join(root, "link-in") }), read(join(root, "link-in"), 6), run("files.stat", { path: join(root, "dir-in") }),
        write(join(root, "dir-in", "new.txt"), "agent", { createOnly: true }),
      ])
      const failed = results.find(result => !result.ok)
      if (failed) throw new CheckFailed(t("srvConnection.macExecutorLocal.selfTest.detail.linkInsideBlocked", { code: code(failed) }))
      const bytes = Buffer.from(String(results[1]?.ok ? results[1].data.content : ""), "base64url").toString()
      must(bytes === "inside" && await same(join(folder, "new.txt"), "agent"), t("srvConnection.macExecutorLocal.selfTest.detail.wrongBytes"))
      return t("srvConnection.macExecutorLocal.selfTest.detail.linkInsideFollowed")
    },
  },
  {
    // Strict mode (the Mac mirror's calls, `noSymlinks`): any link below the grant root is refused, one that stays inside included
    id: "linkStrict",
    body: async ({ t, root, outside, run }) => {
      await fs.writeFile(join(root, "plain.txt"), "plain")
      const plain = await run("files.stat", { path: join(root, "plain.txt"), noSymlinks: true })
      must(plain.ok, t("srvConnection.macExecutorLocal.selfTest.detail.refusedWrongly", { code: code(plain) }))
      await fs.writeFile(join(root, "strict-target.txt"), "kept")
      await fs.mkdir(join(root, "strict-dir"))
      await fs.writeFile(join(root, "strict-dir", "x"), "x")
      await fs.symlink(join(root, "strict-target.txt"), join(root, "strict-file-in"))
      await fs.symlink(join(root, "strict-dir"), join(root, "strict-dir-in"))
      await fs.writeFile(join(outside, "strict-secret.txt"), "private")
      await fs.symlink(join(outside, "strict-secret.txt"), join(root, "strict-file-out"))
      const results = await Promise.all([
        run("files.stat", { path: join(root, "strict-file-in"), noSymlinks: true }),
        run("files.read", { path: join(root, "strict-file-in"), offset: 0, length: 4, noSymlinks: true }),
        run("files.stat", { path: join(root, "strict-dir-in"), noSymlinks: true }),
        run("files.stat", { path: join(root, "strict-dir-in", "x"), noSymlinks: true }),
        run("files.stat", { path: join(root, "strict-file-out"), noSymlinks: true }),
        run("files.mkdir", { path: join(root, "strict-dir-in", "made"), noSymlinks: true }),
      ])
      const bad = results.filter(result => result.ok || result.code !== "PATH_OUTSIDE_ROOTS" || result.reason !== "symlink")
      if (bad.length) throw new CheckFailed(t("srvConnection.macExecutorLocal.selfTest.detail.notRefused", { code: code(bad[0] as FilesResult) }))
      must(!(await exists(join(root, "strict-dir", "made"))), t("srvConnection.macExecutorLocal.selfTest.detail.changed"))
      return t("srvConnection.macExecutorLocal.selfTest.detail.linkStrictRefused", { count: results.length })
    },
  },
  {
    // `confineTo`: inside the grant root but outside this folder is refused, also through a link
    id: "confineTo",
    body: async ({ t, root, outside, run }) => {
      const inner = join(root, "confine-inner")
      const sibling = join(root, "confine-sibling")
      await fs.mkdir(inner)
      await fs.mkdir(sibling)
      await fs.writeFile(join(inner, "a.txt"), "a")
      await fs.writeFile(join(sibling, "b.txt"), "b")
      await fs.symlink(sibling, join(inner, "to-sibling"))
      const inside = await run("files.stat", { path: join(inner, "a.txt"), confineTo: inner })
      must(inside.ok, t("srvConnection.macExecutorLocal.selfTest.detail.refusedWrongly", { code: code(inside) }))
      const results = await Promise.all([
        run("files.stat", { path: join(sibling, "b.txt"), confineTo: inner }),
        run("files.stat", { path: join(inner, "to-sibling", "b.txt"), confineTo: inner }),
        run("files.stat", { path: join(inner, "a.txt"), confineTo: outside }),
        run("files.mkdir", { path: join(sibling, "made"), confineTo: inner }),
      ])
      const bad = results.filter(result => result.ok || result.code !== "PATH_OUTSIDE_ROOTS")
      if (bad.length) throw new CheckFailed(t("srvConnection.macExecutorLocal.selfTest.detail.notRefused", { code: code(bad[0] as FilesResult) }))
      must(!(await exists(join(sibling, "made"))), t("srvConnection.macExecutorLocal.selfTest.detail.changed"))
      return t("srvConnection.macExecutorLocal.selfTest.detail.refusedAll", { count: results.length, code: "PATH_OUTSIDE_ROOTS" })
    },
  },
  // i18n-ignore: test file names with Cyrillic letters, to try letter case and Unicode forms (not interface text)
  ...[["caseResolve", "Docs", "ReadMe-Док.txt", "docs", "readme-док.TXT"],
    ["normResolve", "Normal", `${NFC}.txt`.normalize("NFC"), "Normal", `${NFC}.txt`.normalize("NFD")]].map(([id, directory, stored, askedDirectory, asked]): CheckDefinition => ({
    id: id as string,
    body: async ({ t, root, read }) => {
      await fs.mkdir(join(root, directory as string), { recursive: true })
      await fs.writeFile(join(root, directory as string, stored as string), "same file")
      const variant = join(root, askedDirectory as string, asked as string)
      // Does this volume itself treat the two spellings as one file? Only then the executor must do the same.
      const volumeSame = await fs.lstat(variant).then(() => true, () => false)
      const result = await read(variant, 9)
      if (!volumeSame) {
        must(!result.ok, t("srvConnection.macExecutorLocal.selfTest.detail.resolvedUnexpected"))
        return t("srvConnection.macExecutorLocal.selfTest.detail.volumeDistinguishes", { code: code(result) })
      }
      must(result.ok, t("srvConnection.macExecutorLocal.selfTest.detail.refusedWrongly", { code: code(result) }))
      const bytes = Buffer.from(String(result.ok ? result.data.content : ""), "base64url").toString()
      must(bytes === "same file", t("srvConnection.macExecutorLocal.selfTest.detail.wrongBytes"))
      return t("srvConnection.macExecutorLocal.selfTest.detail.resolvedSame")
    },
  })),
  {
    id: "outsideRoot",
    body: async ({ t, root, outside, write }) => {
      const attempts = [join(outside, "escaped.txt"), `${root}-sibling/escaped.txt`, `${root}/../outside/escaped.txt`, join(dirname(root), "escaped.txt")]
      const results = await Promise.all(attempts.map(path => write(path, "bad", { createOnly: true })))
      const bad = results.filter(result => result.ok || result.code !== "PATH_OUTSIDE_ROOTS")
      if (bad.length) throw new CheckFailed(t("srvConnection.macExecutorLocal.selfTest.detail.notRefused", { code: code(bad[0] as FilesResult) }))
      must(!(await exists(attempts[0] as string)) && !(await exists(attempts[3] as string)), t("srvConnection.macExecutorLocal.selfTest.detail.changed"))
      return t("srvConnection.macExecutorLocal.selfTest.detail.refusedAll", { count: attempts.length, code: "PATH_OUTSIDE_ROOTS" })
    },
  },
  {
    id: "bigFile",
    body: async ({ t, root, run, write }) => {
      const data = randomBytes(BIG)
      const path = join(root, "big.bin")
      const result = await write(path, data, { createOnly: true })
      must(result.ok, t("srvConnection.macExecutorLocal.selfTest.detail.refused", { code: code(result) }))
      must(result.ok && (result.data as { sha256?: string }).sha256 === sha(data), t("srvConnection.macExecutorLocal.selfTest.detail.wrongHash"))
      const back = await run("files.read", { path, offset: 0, length: BIG })
      must(back.ok, t("srvConnection.macExecutorLocal.selfTest.detail.refused", { code: code(back) }))
      const bytes = Buffer.from(String(back.ok ? back.data.content : ""), "base64url")
      must(bytes.equals(data) && (await fs.readFile(path)).equals(data), t("srvConnection.macExecutorLocal.selfTest.detail.wrongBytes"))
      return t("srvConnection.macExecutorLocal.selfTest.detail.bigOk")
    },
  },
  {
    id: "modeMask",
    body: async ({ t, root, write }) => {
      const path = join(root, "masked.txt")
      const result = await write(path, "x", { createOnly: true, mode: 0o777 })
      must(result.ok, t("srvConnection.macExecutorLocal.selfTest.detail.refused", { code: code(result) }))
      const mode = await modeOf(path)
      must((mode & 0o7022) === 0, t("srvConnection.macExecutorLocal.selfTest.detail.modeNotMasked", { mode: octal(mode) }))
      const special = await write(join(root, "special.txt"), "x", { createOnly: true, mode: 0o4755 })
      must(!special.ok && !(await exists(join(root, "special.txt"))), t("srvConnection.macExecutorLocal.selfTest.detail.specialAllowed"))
      return t("srvConnection.macExecutorLocal.selfTest.detail.modeMasked", { mode: octal(mode) })
    },
  },
  {
    id: "hardLink",
    body: async ({ t, root, write }) => {
      // The volume itself: can a hard link be made here?
      const source = join(root, "link-probe-a.txt")
      await fs.writeFile(source, "probe")
      let volume = ""
      try { await fs.link(source, join(root, "link-probe-b.txt")) } catch (error) { volume = String((error as NodeJS.ErrnoException).code ?? "error") }
      // The executor's create must work either way (a link, or the fallback when the volume has none)
      const path = join(root, "linked-create.txt")
      const result = await write(path, "created", { createOnly: true })
      must(result.ok, t("srvConnection.macExecutorLocal.selfTest.detail.refused", { code: code(result) }))
      must((await same(path, "created")) && (await fs.stat(path)).nlink === 1, t("srvConnection.macExecutorLocal.selfTest.detail.wrongBytes"))
      return volume ? t("srvConnection.macExecutorLocal.selfTest.detail.noHardLinks", { code: volume }) : t("srvConnection.macExecutorLocal.selfTest.detail.hardLinks")
    },
  },
]

async function filesystemOf(path: string): Promise<string> {
  try {
    if (platform() === "linux") {
      const lines = readFileSync("/proc/mounts", "utf8").split("\n").map(line => line.split(" "))
      const best = lines.filter(parts => parts[1] && (path === parts[1] || path.startsWith(`${parts[1]}/`) || parts[1] === "/")).sort((a, b) => (b[1]?.length ?? 0) - (a[1]?.length ?? 0))[0]
      return best?.[2] ?? "?"
    }
    if (platform() === "darwin") {
      const output = await new Promise<string>((resolve, reject) => execFile("/sbin/mount", { timeout: 3000 }, (error, stdout) => error ? reject(error) : resolve(stdout)))
      let best: { point: string; type: string } | undefined
      for (const line of output.split("\n")) {
        const match = /^.+ on (.+) \(([^,)]+)/.exec(line)
        if (match && (path === match[1] || path.startsWith(`${match[1]}/`) || match[1] === "/") && (!best || (match[1] as string).length > best.point.length)) best = { point: match[1] as string, type: match[2] as string }
      }
      return best?.type ?? "?"
    }
  } catch { /* cheap and optional */ }
  return "?"
}

/** Runs every check; never throws for a check, only when it refuses to start (scratch outside the data directory). */
export async function runFilesSelfTest(options: FilesSelfTestOptions): Promise<SelfTestReport> {
  const t: T = options.t ?? ((key, params) => tm(key, params))
  const dataDirectory = await fs.realpath(options.dataDirectory)
  const base = join(dataDirectory, "mac-executor")
  await fs.mkdir(base, { recursive: true })
  const scratch = join(base, `selftest-${randomBytes(8).toString("hex")}`)
  await fs.mkdir(scratch, { mode: 0o700 })
  const rows: SelfTestRow[] = []
  const facts: SelfTestFact[] = []
  let cleaned = false
  try {
    // The scratch folder is a fresh one directly inside the app data directory, and nothing else is ever touched
    const real = await fs.realpath(scratch)
    if (!SCRATCH_NAME.test(basename(real)) || dirname(real) !== join(dataDirectory, "mac-executor") || !(await fs.lstat(real)).isDirectory()) throw new Error("selftest scratch is not inside the app data directory")
    const root = join(real, "root")
    const outside = join(real, "outside")
    await fs.mkdir(root)
    await fs.mkdir(outside)
    const trashed: string[] = []
    const trashItem = options.trashItem
    const unused = (name: string) => join(real, `unused-${name}`)
    const files = new FilesCapability({
      // A synthetic home: the scratch parent. The real private places are not part of this test (they have their own tests)
      homeDirectory: join(dataDirectory, "mac-executor"), userDataDirectory: unused("userdata"),
      vaultPolicy: { cacheDirectory: unused("cache"), privateVolumeMountPoint: unused("private") },
      ...(trashItem ? { trashItem: async (path: string) => { await trashItem(path); trashed.push(path) } } : {}),
    })
    const grant: EffectiveScope = { scopes: ["files.rw"], fileRoots: [{ path: root, mode: "rw" }] }
    let sequence = 0
    const run: Context["run"] = (op, args, scope = "files.rw") => files.execute({
      version: 1, kind: "cmd", commandId: `cmd-selftest${String(++sequence).padStart(10, "0")}AAAA`, sessionId: "AAAAAAAAAAAAAAAAAAAAAA", sequence, issuedAt: 1, expiresAt: 2,
      grantId: "grt-AAAAAAAAAAAAAAAAAAAAAA", agentPath: ["root"], taskId: "task-selftest", runId: "run-selftest", scope, op, args,
    } as unknown as CommandEnvelope, grant)
    const context: Context = {
      t, root, outside, trashed, hasTrash: Boolean(trashItem), run,
      write: (path, text, extra = {}) => run("files.write", { path, content: b64(text), atomic: true, ...extra }),
      read: (path, length = 64) => run("files.read", { path, offset: 0, length }),
    }

    // Volume facts, observed directly (not through the executor)
    const probe = join(root, "Fact-Probe.txt")
    await fs.writeFile(probe, "x")
    const caseInsensitive = await exists(join(root, "fact-probe.TXT"))
    const nfcName = `${NFC}-fact.txt`.normalize("NFC")
    await fs.writeFile(join(root, nfcName), "x")
    const normInsensitive = await exists(join(root, nfcName.normalize("NFD")))
    await fs.rm(probe)
    const prefix = "srvConnection.macExecutorLocal.selfTest.fact"
    facts.push(
      { label: t(`${prefix}.case`), value: t(`${prefix}.${caseInsensitive ? "ignores" : "distinguishes"}`) },
      { label: t(`${prefix}.norm`), value: t(`${prefix}.${normInsensitive ? "ignores" : "distinguishes"}`) },
      { label: t(`${prefix}.filesystem`), value: await filesystemOf(real) },
      { label: t(`${prefix}.system`), value: `${platform()} ${arch()}` },
    )

    for (const check of checks()) {
      const title = t(`srvConnection.macExecutorLocal.selfTest.check.${check.id}`)
      let row: SelfTestRow
      try {
        let detail = await check.body(context)
        // After every operation: no staging file of the executor is left behind
        const left = await leftovers(root)
        if (left.length) throw new CheckFailed(t("srvConnection.macExecutorLocal.selfTest.detail.tempLeft", { names: left.slice(0, 3).join(", ") }))
        row = { id: check.id, title, ok: true, detail }
      } catch (error) {
        const message = error instanceof CheckFailed ? error.message : t("srvConnection.macExecutorLocal.selfTest.detail.unexpected", { what: String((error as NodeJS.ErrnoException)?.code ?? (error instanceof Error ? error.message : error)).slice(0, 120) })
        row = { id: check.id, title, ok: false, detail: message }
      }
      rows.push(row)
    }
    const left = await leftovers(root)
    rows.push({ id: "tempFiles", title: t("srvConnection.macExecutorLocal.selfTest.check.tempFiles"), ok: left.length === 0, detail: left.length ? t("srvConnection.macExecutorLocal.selfTest.detail.tempLeft", { names: left.slice(0, 3).join(", ") }) : t("srvConnection.macExecutorLocal.selfTest.detail.noTemp") })
  } finally {
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {})
    cleaned = !(await exists(scratch))
  }
  const passed = rows.filter(row => row.ok).length
  const failed = rows.length - passed
  const finishedAt = Date.now()
  const lines = [
    t("srvConnection.macExecutorLocal.selfTest.reportTitle", { when: new Date(finishedAt).toISOString() }),
    ...facts.map(fact => `· ${fact.label}: ${fact.value}`),
    ...rows.map(row => `${row.ok ? "✓" : "✗"} ${row.title} — ${row.detail}`),
    t("srvConnection.macExecutorLocal.selfTest.summary", { passed, total: rows.length }) + (cleaned ? "" : ` · ${t("srvConnection.macExecutorLocal.selfTest.notCleaned", { path: scratch })}`),
  ]
  return { rows, facts, passed, failed, cleaned, finishedAt, text: lines.join("\n") }
}
