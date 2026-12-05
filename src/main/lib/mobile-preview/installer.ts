/**
 * «Эмулятор телефона»: one-click install of everything the Phone panel needs on a Gora server.
 *
 *   SDK pieces (emulator, platform-tools, an x86_64 system image): downloaded from Google's official repository into the Gora
 *   profile (`<profile>/mobile-emulator/sdk`), each file sha1-checked against Google's list, resumable;
 *   image: built by the agent's rootless Docker from deploy/mobile-emulator/Dockerfile (Debian + the libraries the emulator needs).
 *
 * The owner must accept the Android SDK licence first (the text comes from Google's list and is shown in the page): `install`
 * refuses without it. State lives on disk (`install.json`, `license.json`, `.part` files), progress in memory. Every outside
 * effect (network, Docker, unzip, disk size) is injected, so the whole machine runs against fakes in tests.
 */
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises"
import { randomBytes } from "node:crypto"
import { dirname, join } from "node:path"
import {
  ANDROID_LICENSE_URL, EMULATOR_ERROR_HINTS, EMULATOR_IDLE_JOB,
  type EmulatorComponent, type EmulatorErrorCode, type EmulatorJob, type EmulatorLicense, type EmulatorStatus, type EmulatorUpdateInfo, type KvmState,
} from "../../../shared/mobile-emulator"
import type { DockerExec } from "../local-models/docker"
import { ManifestError, REPO_MANIFEST, SYSTEM_IMAGE_CANDIDATES, compareRevisions, licenseHash, planInstall, systemImageManifestUrl, type InstallPlan } from "./emulator-manifest"
import { FileJobError, type DownloadOptions } from "./emulator-files"

const GiB = 1024 ** 3
/** The folder name the device container expects for the system image (service.ts mounts it at android-35/default/x86_64). */
const SYSIMG_REL = "system-images/android-35/default/x86_64"
const EXTRACT_LIMIT = 6 * GiB
const DEFAULT_IMAGE = "gora-android-ui35:20261017"
/** Conventional toolchain folder of a host that already has the pieces: used as it is when present (nothing to download for the SDK). */
const LEGACY_SDK = "/opt/gora/android/sdk"

export class EmulatorInstallError extends Error {
  constructor(readonly code: EmulatorErrorCode, message?: string) { super(message ?? EMULATOR_ERROR_HINTS[code]) }
}

export interface SdkLayout {
  sdkDir: string
  sysImageDir: string
  source: "managed" | "external" | "none"
}

export const managedDir = (profileDir: string) => join(profileDir, "mobile-emulator")

const complete = async (layout: { sdkDir: string; sysImageDir: string }, exists: (path: string) => Promise<boolean>) =>
  (await exists(join(layout.sdkDir, "emulator", "emulator"))) && (await exists(join(layout.sdkDir, "platform-tools", "adb"))) && (await exists(join(layout.sysImageDir, "system.img")))

/**
 * Where the device container's SDK pieces come from: the owner's explicit `GORA_MOBILE_SDK_DIR` (and `GORA_MOBILE_SYSIMG_DIR`), else the
 * one the installer put into the Gora profile, else an older toolchain folder that already has them, else (none) the managed folder.
 */
export async function resolveSdkLayout(env: NodeJS.ProcessEnv, profileDir: string, exists: (path: string) => Promise<boolean>): Promise<SdkLayout> {
  const managedSdk = join(managedDir(profileDir), "sdk")
  const managed = { sdkDir: managedSdk, sysImageDir: join(managedSdk, SYSIMG_REL) }
  if (env.GORA_MOBILE_SDK_DIR?.trim() || env.GORA_MOBILE_SYSIMG_DIR?.trim()) {
    const sdkDir = (env.GORA_MOBILE_SDK_DIR?.trim() || LEGACY_SDK).replace(/\/+$/, "")
    const sysImageDir = (env.GORA_MOBILE_SYSIMG_DIR?.trim() || join(dirname(sdkDir), "sysimg/x86_64")).replace(/\/+$/, "")
    return { sdkDir, sysImageDir, source: "external" }
  }
  if (await complete(managed, exists)) return { ...managed, source: "managed" }
  const legacy = { sdkDir: LEGACY_SDK, sysImageDir: join(dirname(LEGACY_SDK), "sysimg/x86_64") }
  if (await complete(legacy, exists)) return { ...legacy, source: "external" }
  return { ...managed, source: "none" }
}

interface InstallRecord {
  versions: Partial<Record<Exclude<EmulatorComponent, "image">, string>>
  systemImageTag?: string
  dockerfileHash?: string
  installedAt: number
}

export interface InstallerDeps {
  env: NodeJS.ProcessEnv
  profileDir: string
  exec: DockerExec
  fetchText(url: string, signal?: AbortSignal): Promise<string>
  download(options: DownloadOptions): Promise<void>
  extract(zip: string, dest: string, maxBytes: number, signal?: AbortSignal): Promise<void>
  freeBytes(dir: string): Promise<number | null>
  devicesRunning(): number
  /** Whether a container could open /dev/kvm (`image` is the emulator image when it is already there). */
  kvm(image: string | null): Promise<KvmState>
  /** The agent Docker is configured on this server. */
  dockerConfigured(): boolean
  /** The OS user the Gora server runs as (shown in the KVM command). */
  serviceUser(): string
  /** Free bytes where the rootless Docker keeps its images, and whether that is the same filesystem as the Gora profile (null = unknown). */
  dockerRoot?(): Promise<{ free: number | null; sameFilesystem: boolean } | null>
  dockerfile: string
  dockerfileHash: string
  now(): number
  exists(path: string): Promise<boolean>
}

/** How long a Docker probe, the size of the managed folder and Google's package list are reused (status is polled every few seconds). */
const STATE_TTL_MS = 10_000
const PLAN_TTL_MS = 3 * 60_000
/** The room an image build needs in the Docker root. */
const IMAGE_BYTES = 2 * GiB
const TEMP_NAME = /^(.+)\.(new|old)-[0-9a-f]{6}$/

const emptyJob = (): EmulatorJob => ({ ...EMULATOR_IDLE_JOB })

async function dirBytes(dir: string, limit = 64 * GiB): Promise<number> {
  let total = 0
  const walk = async (path: string): Promise<void> => {
    if (total > limit) return
    let entries
    try { entries = await readdir(path, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const child = join(path, entry.name)
      if (entry.isDirectory()) await walk(child)
      else if (entry.isFile()) total += (await stat(child).catch(() => null))?.size ?? 0
    }
  }
  await walk(dir)
  return total
}

export function createEmulatorInstaller(deps: InstallerDeps) {
  const root = managedDir(deps.profileDir)
  const sdkDir = join(root, "sdk")
  const downloadsDir = join(root, "downloads")
  const image = deps.env.GORA_MOBILE_IMAGE || DEFAULT_IMAGE
  let job: EmulatorJob = emptyJob()
  let controller: AbortController | null = null
  let running: Promise<void> | null = null
  /** Set synchronously by install/remove before their first await, so two quick calls cannot both pass the BUSY guard. */
  let starting = false
  let dockerCache: { at: number; value: { rootless: boolean | null; imagePresent: boolean; imageSize: number | null } } | null = null
  let dirCache: { at: number; value: number } | null = null
  let planCache: { at: number; plan: InstallPlan } | null = null
  const speed: Array<{ t: number; bytes: number }> = []

  const readJson = async <T>(name: string): Promise<T | null> => {
    try { return JSON.parse(await readFile(join(root, name), "utf8")) as T } catch { return null }
  }
  const writeJson = async (name: string, value: unknown) => {
    await mkdir(root, { recursive: true, mode: 0o755 })
    const tmp = join(root, `${name}.${randomBytes(4).toString("hex")}.tmp`)
    await writeFile(tmp, JSON.stringify(value), { mode: 0o644 })
    await rename(tmp, join(root, name))
  }
  const active = () => ["manifest", "downloading", "extracting", "building", "removing"].includes(job.phase)
  const setJob = (patch: Partial<EmulatorJob>) => { job = { ...job, ...patch } }

  const dropCaches = () => { dockerCache = null; dirCache = null }

  async function dockerState(fresh = false): Promise<{ rootless: boolean | null; imagePresent: boolean; imageSize: number | null }> {
    if (!fresh && dockerCache && deps.now() - dockerCache.at < STATE_TTL_MS) return dockerCache.value
    const value = await probeDocker()
    dockerCache = { at: deps.now(), value }
    return value
  }

  async function probeDocker(): Promise<{ rootless: boolean | null; imagePresent: boolean; imageSize: number | null }> {
    let rootless: boolean | null = null
    try { rootless = /name=rootless/.test((await deps.exec(["info", "--format", "{{json .SecurityOptions}}"], { timeoutMs: 15_000 })).stdout) } catch { rootless = null }
    if (rootless === null) return { rootless, imagePresent: false, imageSize: null }
    try {
      const size = Number((await deps.exec(["image", "inspect", "--format", "{{.Size}}", image], { timeoutMs: 15_000 })).stdout.trim())
      return { rootless, imagePresent: true, imageSize: Number.isFinite(size) ? size : null }
    } catch { return { rootless, imagePresent: false, imageSize: null } }
  }

  async function licenseState(): Promise<{ accepted: boolean; hash: string | null }> {
    const record = await readJson<{ hash: string }>("license.json")
    return { accepted: Boolean(record?.hash), hash: record?.hash ?? null }
  }

  /** Google's package list; reused for a few minutes unless `fresh` (install and the licence dialog always read the live text). */
  async function fetchPlan(fresh: boolean, signal?: AbortSignal): Promise<InstallPlan> {
    if (!fresh && planCache && deps.now() - planCache.at < PLAN_TTL_MS) return planCache.plan
    const plan = await fetchPlanLive(signal)
    planCache = { at: deps.now(), plan }
    return plan
  }

  async function fetchPlanLive(signal?: AbortSignal): Promise<InstallPlan> {
    let repoXml: string
    try { repoXml = await deps.fetchText(REPO_MANIFEST, signal) } catch (error) {
      if (signal?.aborted) throw error
      throw new EmulatorInstallError("OFFLINE", `${EMULATOR_ERROR_HINTS.OFFLINE} ${(error as Error).message}`.slice(0, 240))
    }
    const tags = [...new Set(SYSTEM_IMAGE_CANDIDATES.map((candidate) => candidate.tag))]
    const systemImageXmls: Array<{ tag: string; api: number; xml: string }> = []
    for (const tag of tags) {
      let xml: string
      try { xml = await deps.fetchText(systemImageManifestUrl(tag), signal) } catch (error) {
        if (signal?.aborted) throw error
        if (tag === "default") throw new EmulatorInstallError("OFFLINE", `${EMULATOR_ERROR_HINTS.OFFLINE} ${(error as Error).message}`.slice(0, 240))
        continue
      }
      for (const candidate of SYSTEM_IMAGE_CANDIDATES) if (candidate.tag === tag) systemImageXmls.push({ tag, api: candidate.api, xml })
    }
    try { return planInstall(repoXml, systemImageXmls) } catch (error) {
      if (error instanceof ManifestError) throw new EmulatorInstallError("MANIFEST", `${EMULATOR_ERROR_HINTS.MANIFEST} (${error.message})`)
      throw error
    }
  }

  /** What is on this server now (no Docker run, cheap enough to call inside an install). */
  async function presence(fresh = false) {
    const layout = await resolveSdkLayout(deps.env, deps.profileDir, deps.exists)
    const [emulator, platformTools, systemImage] = await Promise.all([
      deps.exists(join(layout.sdkDir, "emulator", "emulator")), deps.exists(join(layout.sdkDir, "platform-tools", "adb")), deps.exists(join(layout.sysImageDir, "system.img")),
    ])
    const available = deps.dockerConfigured()
    const docker = available ? await dockerState(fresh) : { rootless: null, imagePresent: false, imageSize: null }
    return { layout, emulator, platformTools, systemImage, available, docker }
  }

  /** Size of the managed folder: walked at most every STATE_TTL_MS, and not at all during a job (the download counters stand in). */
  async function usedBytes(): Promise<number> {
    if (active()) return (dirCache?.value ?? 0) + (job.phase === "downloading" ? job.bytes : 0)
    if (dirCache && deps.now() - dirCache.at < STATE_TTL_MS) return dirCache.value
    const value = await dirBytes(root)
    dirCache = { at: deps.now(), value }
    return value
  }

  async function status(): Promise<EmulatorStatus> {
    const { layout, emulator, platformTools, systemImage, available, docker } = await presence()
    const record = await readJson<InstallRecord>("install.json")
    const license = await licenseState()
    const installed = available && emulator && platformTools && systemImage && docker.imagePresent
    return {
      available,
      rootless: docker.rootless,
      rootDaemonAllowed: deps.env.GORA_MOBILE_ALLOW_ROOT_DAEMON === "1",
      serviceUser: deps.serviceUser(),
      kvm: available ? await deps.kvm(docker.imagePresent ? image : null) : "unknown",
      image: { name: image, present: docker.imagePresent, sizeBytes: docker.imageSize },
      sdk: { source: layout.source, emulator, platformTools, systemImage },
      installed,
      versions: record?.versions ?? {},
      devicesRunning: deps.devicesRunning(),
      diskUsedBytes: (await usedBytes()) + (docker.imageSize ?? 0),
      diskFreeBytes: await deps.freeBytes(deps.profileDir),
      downloadBytes: installed ? 0 : null,
      license: { url: ANDROID_LICENSE_URL, accepted: license.accepted },
      job,
    }
  }

  /** The licence text from Google's list, and whether this exact text was accepted before. */
  async function license(): Promise<EmulatorLicense> {
    const plan = await fetchPlan(true)
    const hash = licenseHash(plan.licenseText)
    const state = await licenseState()
    return { id: plan.licenseId, url: ANDROID_LICENSE_URL, text: plan.licenseText, hash, accepted: state.hash === hash }
  }

  async function check(): Promise<EmulatorUpdateInfo> {
    const plan = await fetchPlan(false)
    const latest = { platformTools: plan.platformTools.revision, emulator: plan.emulator.revision, systemImage: plan.systemImage.revision }
    const record = await readJson<InstallRecord>("install.json")
    const newerPieces = Boolean(record) && (Object.keys(latest) as Array<keyof typeof latest>).some((key) => !record!.versions[key] || compareRevisions(latest[key], record!.versions[key]!) > 0)
    // The image is rebuilt when the repo's Dockerfile changed since it was built (an install from before the hash was recorded is left alone).
    const imageOutdated = Boolean(record?.dockerfileHash) && record!.dockerfileHash !== deps.dockerfileHash
    const updateAvailable = newerPieces || imageOutdated
    return { latest, updateAvailable }
  }

  function progressBytes(done: number) {
    const now = deps.now()
    speed.push({ t: now, bytes: done })
    while (speed.length > 2 && now - speed[0]!.t > 5000) speed.shift()
    const first = speed[0]!
    const rate = now > first.t ? Math.max(0, ((done - first.bytes) * 1000) / (now - first.t)) : 0
    setJob({ bytes: done, bytesPerSec: Math.round(rate) })
  }

  /** Download, unpack and place one SDK archive. Returns once `<sdk>/<finalRel>` exists. */
  async function placeArchive(component: Exclude<EmulatorComponent, "image">, archive: { url: string; size: number; sha1: string }, finalRel: string, signal: AbortSignal): Promise<void> {
    const zip = join(downloadsDir, `${component}-${archive.sha1.slice(0, 12)}.zip`)
    speed.length = 0
    setJob({ phase: "downloading", component, bytes: 0, total: archive.size, bytesPerSec: 0 })
    try {
      await deps.download({ url: archive.url, dest: zip, size: archive.size, sha1: archive.sha1, onBytes: progressBytes, signal })
    } catch (error) {
      if (error instanceof FileJobError) throw new EmulatorInstallError(error.code, `${EMULATOR_ERROR_HINTS[error.code]} ${error.message}`.slice(0, 260))
      throw error
    }
    setJob({ phase: "extracting", bytes: 0, total: 0, bytesPerSec: 0 })
    const final = join(sdkDir, finalRel)
    const temp = `${final}.new-${randomBytes(3).toString("hex")}`
    try {
      await mkdir(dirname(final), { recursive: true })
      await deps.extract(zip, temp, EXTRACT_LIMIT, signal)
      // Running containers mount these folders read-only: never swap one under them. The old folder is kept aside until the new one is in.
      const hadOld = await deps.exists(final)
      if (hadOld && deps.devicesRunning() > 0) throw new EmulatorInstallError("IN_USE")
      const old = `${final}.old-${randomBytes(3).toString("hex")}`
      if (hadOld) await rename(final, old)
      try { await rename(temp, final) } catch (error) {
        if (hadOld) await rename(old, final).catch(() => undefined)
        throw error
      }
      if (hadOld) await rm(old, { recursive: true, force: true }).catch(() => undefined)
    } catch (error) {
      await rm(temp, { recursive: true, force: true }).catch(() => undefined)
      if (signal.aborted) throw error
      if (error instanceof FileJobError) throw new EmulatorInstallError("EXTRACT", `${EMULATOR_ERROR_HINTS.EXTRACT} ${error.message}`.slice(0, 260))
      throw error
    }
    await rm(zip, { force: true })
  }

  async function buildImage(signal: AbortSignal): Promise<void> {
    if (deps.devicesRunning() > 0) throw new EmulatorInstallError("IN_USE")
    setJob({ phase: "building", component: "image", bytes: 0, total: 0, bytesPerSec: 0 })
    const dir = join(root, "build")
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, "Dockerfile"), deps.dockerfile, { mode: 0o644 })
    try {
      await deps.exec(["build", "--pull", "-t", image, "--label", `gora.dockerfile=${deps.dockerfileHash}`, "--label", "gora.keep=true", dir], { timeoutMs: 40 * 60_000 })
    } catch (error) {
      if (signal.aborted) throw error
      throw new EmulatorInstallError("BUILD", `${EMULATOR_ERROR_HINTS.BUILD} ${(error as Error).message}`.slice(-260))
    }
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }

  /** What an install has to fetch or build: missing pieces, and with `update` the ones whose version (or the Dockerfile) changed. */
  function plannedWork(plan: InstallPlan, update: boolean, record: InstallRecord, layout: SdkLayout, here: Awaited<ReturnType<typeof presence>>) {
    // An external SDK (the owner's own folder or an older toolchain) is used as it is: only the image is built.
    const external = layout.source === "external"
    const need = (component: Exclude<EmulatorComponent, "image">, archive: { revision: string }, present: boolean) => !external && (!present || (update && record.versions[component] !== archive.revision))
    return {
      platformTools: need("platformTools", plan.platformTools, here.platformTools),
      emulator: need("emulator", plan.emulator, here.emulator),
      systemImage: need("systemImage", plan.systemImage, here.systemImage),
      image: !here.docker.imagePresent || (update && record.dockerfileHash !== deps.dockerfileHash),
    }
  }

  /** Leftovers of a crash or kill: half-unpacked `*.new-*` folders go; a `*.old-*` folder whose piece is gone is put back. */
  async function sweepTemps(): Promise<void> {
    for (const dir of [sdkDir, dirname(join(sdkDir, SYSIMG_REL))]) {
      let names: string[]
      try { names = await readdir(dir) } catch { continue }
      for (const name of names) {
        const match = TEMP_NAME.exec(name)
        if (!match) continue
        const path = join(dir, name)
        if (match[2] === "old" && !(await deps.exists(join(dir, match[1]!)))) { await rename(path, join(dir, match[1]!)).catch(() => undefined); continue }
        await rm(path, { recursive: true, force: true }).catch(() => undefined)
      }
    }
    await rm(join(root, "build"), { recursive: true, force: true }).catch(() => undefined)
  }

  async function run(plan: InstallPlan, update: boolean, signal: AbortSignal): Promise<void> {
    const record = (await readJson<InstallRecord>("install.json")) ?? { versions: {}, installedAt: 0 }
    const layout = await resolveSdkLayout(deps.env, deps.profileDir, deps.exists)
    const todo = plannedWork(plan, update, record, layout, await presence(true))
    const work: Array<{ component: EmulatorComponent; run: () => Promise<void> }> = []
    if (todo.platformTools) work.push({ component: "platformTools", run: async () => { await placeArchive("platformTools", plan.platformTools, "platform-tools", signal); record.versions.platformTools = plan.platformTools.revision } })
    if (todo.emulator) work.push({ component: "emulator", run: async () => { await placeArchive("emulator", plan.emulator, "emulator", signal); record.versions.emulator = plan.emulator.revision } })
    if (todo.systemImage) work.push({ component: "systemImage", run: async () => { await placeArchive("systemImage", plan.systemImage, SYSIMG_REL, signal); record.versions.systemImage = plan.systemImage.revision; record.systemImageTag = plan.systemImageTag } })
    if (todo.image) work.push({ component: "image", run: async () => { await buildImage(signal); record.dockerfileHash = deps.dockerfileHash } })
    setJob({ steps: work.length, step: 0 })
    for (const [index, item] of work.entries()) {
      signal.throwIfAborted()
      setJob({ step: index + 1, component: item.component })
      await item.run()
      record.installedAt = deps.now()
      await writeJson("install.json", record)
    }
    await rm(downloadsDir, { recursive: true, force: true }).catch(() => undefined)
  }

  const sizeOf = async (path: string) => (await stat(path).catch(() => null))?.size ?? 0

  /** Room in the profile for the pieces still to fetch (zip plus unpacked, minus what earlier runs already left on disk) and, apart from the Docker root, for the image. */
  async function spaceNeeded(plan: InstallPlan, todo: ReturnType<typeof plannedWork>) {
    let sdk = 0
    for (const component of ["platformTools", "emulator", "systemImage"] as const) {
      if (!todo[component]) continue
      const archive = plan[component]
      const zip = join(downloadsDir, `${component}-${archive.sha1.slice(0, 12)}.zip`)
      const have = Math.min(archive.size, (await sizeOf(zip)) + (await sizeOf(`${zip}.part`)))
      sdk += Math.ceil(archive.size * 2.4) - have
    }
    const dockerRoot = deps.dockerRoot ? await deps.dockerRoot().catch(() => null) : null
    const imageInProfile = todo.image && (!dockerRoot || dockerRoot.sameFilesystem)
    return { profile: sdk > 0 || imageInProfile ? Math.max(0, sdk) + (imageInProfile ? IMAGE_BYTES : 0) + GiB : 0, docker: todo.image && dockerRoot && !dockerRoot.sameFilesystem ? { need: IMAGE_BYTES, free: dockerRoot.free } : null }
  }

  async function install(options: { acceptLicense: boolean; licenseHash?: string; update?: boolean }): Promise<EmulatorJob> {
    if (starting || active() || running) throw new EmulatorInstallError("BUSY")
    starting = true
    try { return await startInstall(options) } finally { starting = false }
  }

  async function startInstall(options: { acceptLicense: boolean; licenseHash?: string; update?: boolean }): Promise<EmulatorJob> {
    if (!deps.dockerConfigured()) throw new EmulatorInstallError("NO_DOCKER")
    if (options.update && deps.devicesRunning() > 0) throw new EmulatorInstallError("IN_USE")
    // The acceptance is for the text the owner saw: the page sends its hash, and it must match the text fetched now.
    if (options.acceptLicense && !options.licenseHash) throw new EmulatorInstallError("LICENSE_REQUIRED")
    await sweepTemps()
    const state = await licenseState()
    let plan: InstallPlan | null = null
    if (!options.acceptLicense && !state.accepted) throw new EmulatorInstallError("LICENSE_REQUIRED")
    setJob({ ...emptyJob(), phase: "manifest", startedAt: deps.now() })
    try {
      const docker = await dockerState(true)
      if (docker.rootless === null) throw new EmulatorInstallError("NO_DOCKER")
      if (docker.rootless === false && deps.env.GORA_MOBILE_ALLOW_ROOT_DAEMON !== "1") throw new EmulatorInstallError("NOT_ROOTLESS")
      plan = await fetchPlan(true)
      const hash = licenseHash(plan.licenseText)
      if (options.acceptLicense ? hash !== options.licenseHash : state.hash !== hash) throw new EmulatorInstallError("LICENSE_REQUIRED")
      const record = (await readJson<InstallRecord>("install.json")) ?? { versions: {}, installedAt: 0 }
      const current = await presence(true)
      const todo = plannedWork(plan, Boolean(options.update), record, current.layout, current)
      if (!todo.platformTools && !todo.emulator && !todo.systemImage && !todo.image) { setJob({ ...emptyJob(), phase: "done", startedAt: job.startedAt }); return job }
      const needed = await spaceNeeded(plan, todo)
      const free = await deps.freeBytes(deps.profileDir)
      if (free !== null && free < needed.profile) throw new EmulatorInstallError("NO_SPACE", `${EMULATOR_ERROR_HINTS.NO_SPACE} ${(needed.profile / GiB).toFixed(1)} GB needed, ${(free / GiB).toFixed(1)} GB free.`)
      if (needed.docker && needed.docker.free !== null && needed.docker.free < needed.docker.need) throw new EmulatorInstallError("NO_SPACE", `${EMULATOR_ERROR_HINTS.NO_SPACE} ${(needed.docker.need / GiB).toFixed(1)} GB needed for the image, ${(needed.docker.free / GiB).toFixed(1)} GB free.`)
      if (options.acceptLicense) await writeJson("license.json", { id: plan.licenseId, hash, acceptedAt: deps.now() })
    } catch (error) {
      const err = error instanceof EmulatorInstallError ? error : new EmulatorInstallError("FAILED", (error as Error).message)
      setJob({ ...emptyJob(), phase: "failed", error: { code: err.code, message: err.message }, startedAt: job.startedAt })
      throw err
    }
    controller = new AbortController()
    const signal = controller.signal
    const finalPlan = plan
    running = (async () => {
      try {
        await mkdir(downloadsDir, { recursive: true })
        await run(finalPlan, Boolean(options.update), signal)
        setJob({ phase: "done", component: null, bytes: 0, total: 0, bytesPerSec: 0, error: null })
      } catch (error) {
        if (signal.aborted) { setJob({ phase: "cancelled", component: null, bytes: 0, total: 0, bytesPerSec: 0, error: null }); return }
        const err = error instanceof EmulatorInstallError ? error : new EmulatorInstallError("FAILED", `${EMULATOR_ERROR_HINTS.FAILED} ${(error as Error).message}`.slice(0, 260))
        setJob({ phase: "failed", error: { code: err.code, message: err.message }, bytes: 0, bytesPerSec: 0 })
      } finally {
        running = null
        controller = null
        dropCaches()
      }
    })()
    return job
  }

  function cancel(): void {
    controller?.abort()
  }

  /** Removes what the installer put in the Gora profile and the image. An external SDK is never touched. Refuses while devices run. */
  async function remove(): Promise<void> {
    if (starting || active() || running) throw new EmulatorInstallError("BUSY")
    starting = true
    try { await removeAll() } finally { starting = false; dropCaches() }
  }

  async function removeAll(): Promise<void> {
    if (deps.devicesRunning() > 0) throw new EmulatorInstallError("IN_USE")
    // `rmi -f` only ever goes to a rootless daemon, like the install (unless the owner chose the root-daemon override).
    if ((await dockerState(true)).rootless === false && deps.env.GORA_MOBILE_ALLOW_ROOT_DAEMON !== "1") throw new EmulatorInstallError("NOT_ROOTLESS")
    setJob({ ...emptyJob(), phase: "removing", startedAt: deps.now() })
    try {
      await rm(sdkDir, { recursive: true, force: true })
      await rm(downloadsDir, { recursive: true, force: true })
      await rm(join(root, "build"), { recursive: true, force: true })
      await rm(join(root, "install.json"), { force: true })
      try { await deps.exec(["rmi", "-f", image], { timeoutMs: 120_000 }) } catch (error) { if (!/No such image/i.test(String((error as Error).message))) throw error }
      setJob({ ...emptyJob(), phase: "done" })
    } catch (error) {
      const err = new EmulatorInstallError("FAILED", `${EMULATOR_ERROR_HINTS.FAILED} ${(error as Error).message}`.slice(0, 240))
      setJob({ ...emptyJob(), phase: "failed", error: { code: err.code, message: err.message } })
      throw err
    }
  }

  /** Everything a start needs is here (no KVM probe): the Phone panel asks this before offering «Запустить». */
  async function isInstalled(): Promise<boolean> {
    const here = await presence()
    return here.available && here.emulator && here.platformTools && here.systemImage && here.docker.imagePresent
  }

  return { status, isInstalled, license, check, install, cancel, remove, image: () => image, whenIdle: () => running ?? Promise.resolve() }
}

export type EmulatorInstaller = ReturnType<typeof createEmulatorInstaller>
