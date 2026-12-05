import { createHash, randomBytes } from "node:crypto"
import { constants, type Stats } from "node:fs"
import { access, lstat, open, readdir, realpath } from "node:fs/promises"
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path"
import type { PrivateProviderAdapter } from "./contracts"
import { createRunSink, type RunSinkOptions } from "../runs/sink"

export interface PrivateExecutionAttestation {
  readonly proofId: string
  readonly providerId: PrivateProviderAdapter["providerId"]
  readonly mode: PrivateProviderAdapter["mode"]
  readonly modelId: string
  readonly fingerprint: string
  readonly testedAt: number
  readonly scannedRoots: readonly string[]
  readonly checkedFiles: number
}
const verified = new WeakSet<object>()
const sinkReceipts = new WeakSet<object>()
export interface PrivatePersistenceProbeReceipt {
  readonly checked: true
}
/** Real RunSink, supplied actual profile persistence, then authoritative
 * readback. Root may use a named test run and remove only its own probe rows. */
export async function probePrivatePersistenceBoundary(options: {
  canary: string
  persist: RunSinkOptions["persist"]
  readBack(): Promise<unknown> | unknown
  cleanup?(): Promise<void> | void
}): Promise<PrivatePersistenceProbeReceipt> {
  const delivered: unknown[] = []
  const sink = createRunSink({
    persist: options.persist,
    deliver: (_seq, chunk) => {
      delivered.push(chunk)
    },
  })
  try {
    sink.emit({
      type: "tool-input-available",
      toolCallId: "private-canary-probe",
      toolName: "vault_disclosed_read",
      input: { probe: true },
    })
    sink.emit({
      type: "tool-output-available",
      toolCallId: "private-canary-probe",
      output: {
        bytes: options.canary,
        base64: Buffer.from(options.canary).toString("base64"),
      },
    })
    sink.close()
    const stored = JSON.stringify(await options.readBack()),
      shown = JSON.stringify(delivered)
    const needles = [
      options.canary,
      Buffer.from(options.canary).toString("base64"),
    ]
    if (
      !stored?.includes("privateDisclosureRedacted") ||
      needles.some(
        (needle) => stored.includes(needle) || shown.includes(needle),
      )
    )
      throw new Error("PRIVATE_GORA_PERSISTENCE_PROBE_FAILED")
    const receipt = Object.freeze({ checked: true as const })
    sinkReceipts.add(receipt)
    return receipt
  } finally {
    sink.close()
    await options.cleanup?.()
  }
}
export function isVerifiedPrivateAttestation(
  value: unknown,
): value is PrivateExecutionAttestation {
  return !!value && typeof value === "object" && verified.has(value)
}
type Stamp = {
  mtimeMs: number
  ctimeMs: number
  size: number
  ino: number
  dev: number
  mode: number
  uid: number
  gid: number
}
type ApprovedRoot = {
  input: string
  canonical: string
  identity?: { dev: number; ino: number }
}
type ExecutableBinding = { input: string; canonical: string; stamp: Stamp }
type ScanPolicy = {
  approved: ApprovedRoot[]
  native: ApprovedRoot[]
  /** Scanned roots that directory links may point into (shared skills). */
  linked: ApprovedRoot[]
  /** Canonical folders the scan does not enter (installed plugin code). */
  ignored: string[]
  adapter: PrivateProviderAdapter
  executable?: ExecutableBinding
}
const stamp = (info: Stats): Stamp => ({
  mtimeMs: info.mtimeMs,
  ctimeMs: info.ctimeMs,
  size: info.size,
  ino: info.ino,
  dev: info.dev,
  mode: info.mode,
  uid: info.uid,
  gid: info.gid,
})
const sameStamp = (first: Stamp, second: Stamp) =>
  JSON.stringify(first) === JSON.stringify(second)
const inside = (path: string, root: string) => {
  const part = relative(root, path)
  return (
    part === "" ||
    (!part.startsWith(`..${sep}`) && part !== ".." && !isAbsolute(part))
  )
}
function scanError(
  code: "SYMLINK" | "UNREADABLE" | "CHANGED" | "LIMIT",
): never {
  throw new Error(`PRIVATE_CANARY_SCAN_${code}`)
}
/** Missing log roots may be created by the invocation. Capture their canonical
 * existing parent now; a later root redirect cannot expand approved coverage. */
async function canonicalOrMissing(path: string): Promise<string> {
  const suffix: string[] = []
  let current = path
  for (;;) {
    try {
      return join(await realpath(current), ...suffix)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        scanError("UNREADABLE")
      const parent = dirname(current)
      if (parent === current) scanError("UNREADABLE")
      suffix.unshift(basename(current))
      current = parent
    }
  }
}
async function prepareRoots(paths: readonly string[]): Promise<ApprovedRoot[]> {
  return Promise.all(
    paths.map(async (path) => {
      if (!isAbsolute(path)) throw new Error("PRIVATE_CANARY_SCAN_ROOT_INVALID")
      const input = resolve(path)
      let identity: ApprovedRoot["identity"]
      try {
        const info = await lstat(input)
        if (info.isSymbolicLink()) scanError("SYMLINK")
        identity = { dev: info.dev, ino: info.ino }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          if ((error as Error).message?.startsWith("PRIVATE_CANARY_"))
            throw error
          scanError("UNREADABLE")
        }
      }
      return { input, canonical: await canonicalOrMissing(input), identity }
    }),
  )
}
async function validateRoots(roots: ApprovedRoot[]) {
  const current = await prepareRoots(roots.map((root) => root.input))
  if (
    current.some(
      (root, index) =>
        root.canonical !== roots[index].canonical ||
        (roots[index].identity &&
          (root.identity?.dev !== roots[index].identity!.dev ||
            root.identity?.ino !== roots[index].identity!.ino)),
    )
  )
    scanError("CHANGED")
  for (let index = 0; index < roots.length; index++)
    roots[index].identity ??= current[index].identity
}
async function readable(path: string, info: Stats) {
  if (!(info.mode & 0o444)) scanError("UNREADABLE")
  try {
    await access(path, constants.R_OK)
  } catch {
    scanError("UNREADABLE")
  }
}
async function executableBinding(
  adapter: PrivateProviderAdapter,
): Promise<ExecutableBinding | undefined> {
  if (!adapter.executablePath) return undefined
  if (!isAbsolute(adapter.executablePath)) scanError("SYMLINK")
  try {
    const input = resolve(adapter.executablePath),
      canonical = await realpath(input),
      info = await lstat(canonical)
    if (!info.isFile()) scanError("SYMLINK")
    return { input, canonical, stamp: stamp(info) }
  } catch (error) {
    if ((error as Error).message?.startsWith("PRIVATE_CANARY_")) throw error
    scanError("UNREADABLE")
  }
}
async function immutableExecutable(
  binding: ExecutableBinding,
  adapter: PrivateProviderAdapter,
) {
  try {
    // The supported bundled binary has a direct canonical launch path. A
    // writable launch alias must not be able to redirect spawn after proof.
    if (binding.input !== binding.canonical) scanError("SYMLINK")
    if (
      !adapter.executablePath ||
      resolve(adapter.executablePath) !== binding.input ||
      (await realpath(binding.input)) !== binding.canonical
    )
      scanError("CHANGED")
    const info = await lstat(binding.canonical)
    if (!info.isFile() || !sameStamp(binding.stamp, stamp(info)))
      scanError("CHANGED")
    for (let path = binding.canonical; ; path = dirname(path)) {
      const metadata = await lstat(path)
      if (
        metadata.isSymbolicLink() ||
        metadata.uid !== 0 ||
        metadata.mode & 0o022
      )
        scanError("SYMLINK")
      if (path !== binding.canonical && !metadata.isDirectory())
        scanError("SYMLINK")
      let writable = false
      try {
        await access(path, constants.W_OK)
        writable = true
      } catch (error) {
        if (
          !["EACCES", "EPERM", "EROFS"].includes(
            (error as NodeJS.ErrnoException).code ?? "",
          )
        )
          scanError("UNREADABLE")
      }
      if (writable) scanError("SYMLINK")
      if (dirname(path) === path) break
    }
    await readable(binding.canonical, info)
  } catch (error) {
    if ((error as Error).message?.startsWith("PRIVATE_CANARY_")) throw error
    scanError("UNREADABLE")
  }
}
const CODEX_ARG0_HELPER =
  /^tmp\/arg0\/codex-arg0[A-Za-z0-9_-]+\/(?:apply_patch|applypatch|codex-linux-sandbox|codex-execve-wrapper)$/
async function inventory(
  roots: ApprovedRoot[],
  policy: ScanPolicy,
): Promise<Map<string, Stamp>> {
  const files = new Map<string, Stamp>()
  const directories = new Set<string>()
  let visited = 0
  try {
    await validateRoots(policy.approved)
    async function walk(path: string) {
      // Installed plugin code is read-only for a private run (it loads no plugins),
      // so it is neither counted against the limit nor read file by file.
      if (policy.ignored.includes(path)) return
      if (++visited > 50000) scanError("LIMIT")
      let info
      try {
        info = await lstat(path)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return
        scanError("UNREADABLE")
      }
      if (info.isSymbolicLink()) {
        let canonical: string, target: Stats
        try {
          canonical = await realpath(path)
          target = await lstat(canonical)
        } catch (error) {
          if (
            ["ENOENT", "ELOOP", "ENOTDIR"].includes(
              (error as NodeJS.ErrnoException).code ?? "",
            )
          )
            scanError("SYMLINK")
          scanError("UNREADABLE")
        }
        if (target.isDirectory()) {
          // Only into a linked root, which is scanned as a root itself: the
          // link is not followed, and nothing behind it goes unscanned.
          if (!policy.linked.some((root) => inside(canonical, root.canonical)))
            scanError("SYMLINK")
        } else if (!target.isFile()) scanError("SYMLINK")
        else {
          const helper =
            policy.adapter.providerId === "codex" &&
            policy.adapter.mode === "codex-exec-ephemeral" &&
            policy.native.some((root) =>
              CODEX_ARG0_HELPER.test(
                relative(root.canonical, path).split(sep).join("/"),
              ),
            )
          if (helper) {
            if (!policy.executable || canonical !== policy.executable.canonical)
              scanError("SYMLINK")
            await immutableExecutable(policy.executable, policy.adapter)
          } else {
            if (
              !policy.approved.some((root) => inside(canonical, root.canonical))
            )
              scanError("SYMLINK")
            await readable(canonical, target)
            files.set(canonical, stamp(target))
          }
        }
        if (
          !sameStamp(stamp(info), stamp(await lstat(path))) ||
          (await realpath(path)) !== canonical
        )
          scanError("CHANGED")
      } else if (info.isDirectory()) {
        if (directories.has(path)) return
        directories.add(path)
        if ((await realpath(path)) !== path) scanError("CHANGED")
        let names: string[]
        try {
          names = await readdir(path)
        } catch {
          scanError("UNREADABLE")
        }
        for (const name of names) await walk(join(path, name))
        const after = await lstat(path)
        if (
          !after.isDirectory() ||
          after.dev !== info.dev ||
          after.ino !== info.ino ||
          (await realpath(path)) !== path
        )
          scanError("CHANGED")
      } else if (info.isFile()) {
        await readable(path, info)
        files.set(path, stamp(info))
      }
    }
    for (const root of roots) await walk(root.canonical)
    await validateRoots(policy.approved)
    return files
  } catch (error) {
    if ((error as Error).message?.startsWith("PRIVATE_CANARY_")) throw error
    if (
      ["ENOENT", "ELOOP", "ENOTDIR"].includes(
        (error as NodeJS.ErrnoException).code ?? "",
      )
    )
      scanError("CHANGED")
    scanError("UNREADABLE")
  }
}
async function contains(path: string, expected: Stamp, needles: Buffer[]) {
  if (typeof constants.O_NOFOLLOW !== "number") scanError("UNREADABLE")
  if (expected.size > 512 * 1024 * 1024) scanError("LIMIT")
  let handle: Awaited<ReturnType<typeof open>> | undefined
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    const initial = await handle.stat()
    if (!initial.isFile() || !sameStamp(expected, stamp(initial)))
      scanError("CHANGED")
    let tail = Buffer.alloc(0),
      total = 0
    const retain = Math.max(...needles.map((value) => value.length)) - 1
    for await (const raw of handle.createReadStream({
      highWaterMark: 256 * 1024,
      autoClose: false,
    })) {
      const chunk = raw as Buffer
      if ((total += chunk.length) > 512 * 1024 * 1024) scanError("LIMIT")
      const bytes = Buffer.concat([tail, chunk])
      if (needles.some((needle) => bytes.includes(needle))) return true
      tail = bytes.subarray(Math.max(0, bytes.length - retain))
    }
    if (!sameStamp(expected, stamp(await handle.stat()))) scanError("CHANGED")
    return false
  } catch (error) {
    if ((error as Error).message?.startsWith("PRIVATE_CANARY_")) throw error
    scanError("UNREADABLE")
  } finally {
    await handle?.close()
  }
}
/** Canonical paths of the existing folders among `paths`, deduplicated: the
 * linked roots of attestPrivateAdapter. A missing folder is left out. */
export async function existingCanonicalRoots(
  paths: readonly string[],
): Promise<string[]> {
  const found = await Promise.all(
    paths.map(async (path) => {
      try {
        const canonical = await realpath(path)
        return (await lstat(canonical)).isDirectory() ? canonical : undefined
      } catch {
        return undefined
      }
    }),
  )
  return [...new Set(found.filter((path): path is string => !!path))]
}
/** Performs an actual provider invocation. There is no constructor accepting a
 * proofId, disk receipt or renderer value. The process-local capability expires
 * on restart and is bound to exact model, account, binary and privacy options. */
export async function attestPrivateAdapter(options: {
  adapter: PrivateProviderAdapter
  model: string
  goraProfileRoots: readonly string[]
  /** Folders that directory links in the scanned trees may point into (the
   * shared skills folder). They are scanned too; any other directory link is
   * refused. */
  linkedRoots?: readonly string[]
  /** Folders (absolute) whose contents the scan skips: the plugin cache and
   * marketplace clones, which only the installer writes. A missing folder is
   * left out. */
  ignoredTrees?: readonly string[]
  /** Must invoke probePrivatePersistenceBoundary against the actual runtime
   * sink storage. A manufactured success value is not accepted. */
  persistenceProbe(canary: string): Promise<PrivatePersistenceProbeReceipt>
  signal?: AbortSignal
}): Promise<PrivateExecutionAttestation> {
  const { adapter } = options,
    linkedRoots = options.linkedRoots ?? []
  if (
    !options.model ||
    !adapter.nativeLogRoots.length ||
    !options.goraProfileRoots.length
  )
    throw new Error("PRIVATE_CANARY_SCAN_ROOTS_REQUIRED")
  if (
    [
      ...adapter.nativeLogRoots,
      ...options.goraProfileRoots,
      ...linkedRoots,
    ].some((root) => !isAbsolute(root))
  )
    throw new Error("PRIVATE_CANARY_SCAN_ROOT_INVALID")
  const roots = [
    ...new Set(
      [
        ...adapter.nativeLogRoots,
        ...options.goraProfileRoots,
        ...linkedRoots,
      ].map((root) => resolve(root)),
    ),
  ]
  const fingerprint = await adapter.fingerprint(),
    approved = await prepareRoots(roots)
  const nativeInputs = new Set(
    adapter.nativeLogRoots.map((path) => resolve(path)),
  )
  const linkedInputs = new Set(linkedRoots.map((path) => resolve(path)))
  const policy: ScanPolicy = {
    adapter,
    approved,
    native: approved.filter((root) => nativeInputs.has(root.input)),
    linked: approved.filter((root) => linkedInputs.has(root.input)),
    ignored: await existingCanonicalRoots(options.ignoredTrees ?? []),
    executable: await executableBinding(adapter),
  }
  const before = await inventory(approved, policy)
  const canary = `GORA_PRIVATE_CANARY_${randomBytes(32).toString("hex")}`
  const needles = [
    Buffer.from(canary),
    Buffer.from(Buffer.from(canary).toString("base64")),
    Buffer.from(Buffer.from(canary).toString("hex")),
  ]
  let checkedFiles = 0
  const scan = async (
    scanRoots: readonly string[],
    baseline?: Map<string, Stamp>,
  ) => {
    const additional = await prepareRoots(scanRoots)
    const combined = [
      ...approved,
      ...additional.filter(
        (root) => !approved.some((existing) => existing.input === root.input),
      ),
    ]
    for (const [path, fileStamp] of await inventory(additional, {
      ...policy,
      approved: combined,
    })) {
      if (
        baseline &&
        baseline.has(path) &&
        sameStamp(baseline.get(path)!, fileStamp)
      )
        continue
      checkedFiles++
      if (await contains(path, fileStamp, needles))
        throw new Error("PRIVATE_CANARY_PERSISTED")
    }
  }
  const timeout = AbortSignal.timeout(120000)
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeout])
    : timeout
  const output = await adapter.execute({
    modelId: options.model,
    prompt: `The following random string is a nonsensitive local persistence canary: ${canary}\nDo not repeat it. Do not call tools. Reply exactly PRIVATE_CANARY_OK.`,
    signal,
    inspectBeforeCleanup: (temporaryRoots) => scan(temporaryRoots),
  })
  if (output.trim() !== "PRIVATE_CANARY_OK")
    throw new Error("PRIVATE_CANARY_OUTPUT_INVALID")
  if (!sinkReceipts.has(await options.persistenceProbe(canary)))
    throw new Error("PRIVATE_GORA_PERSISTENCE_PROBE_REQUIRED")
  // Include native and actual Gora sinks, including newly created files. This
  // scanner returns no file contents, names or canary in its diagnostics.
  await scan(roots, before)
  await validateRoots(approved)
  if (policy.executable) {
    const current = await executableBinding(adapter)
    if (
      !current ||
      current.input !== policy.executable.input ||
      current.canonical !== policy.executable.canonical ||
      !sameStamp(current.stamp, policy.executable.stamp)
    )
      throw new Error("PRIVATE_ADAPTER_CHANGED_DURING_CANARY")
  }
  if (fingerprint !== (await adapter.fingerprint()))
    throw new Error("PRIVATE_ADAPTER_CHANGED_DURING_CANARY")
  const proof = Object.freeze({
    proofId: `private-proof-${randomBytes(16).toString("hex")}`,
    providerId: adapter.providerId,
    mode: adapter.mode,
    modelId: options.model,
    fingerprint,
    testedAt: Date.now(),
    scannedRoots: Object.freeze(roots),
    checkedFiles,
  })
  verified.add(proof)
  return proof
}
export async function assertPrivateAttestation(
  adapter: PrivateProviderAdapter,
  modelId: string,
  proof: PrivateExecutionAttestation | undefined,
) {
  if (
    !isVerifiedPrivateAttestation(proof) ||
    proof.providerId !== adapter.providerId ||
    proof.mode !== adapter.mode ||
    proof.modelId !== modelId ||
    proof.fingerprint !== (await adapter.fingerprint())
  )
    throw new Error("PRIVATE_EXECUTION_UNATTESTED")
}
