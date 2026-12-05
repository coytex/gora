/**
 * The effects of an ACP binary install: npm into a prefix with the lock's
 * integrity compared to the pinned one, or a download whose hash is compared
 * to the pinned one (and unpacked: tar.gz member, gzip, raw). Nothing is kept
 * on a mismatch. Runs as the server's own user, writes only below `destDir`.
 */
import { createHash } from "node:crypto"
import { createReadStream, createWriteStream, existsSync, readFileSync } from "node:fs"
import { chmod, mkdir, rename, rm, writeFile } from "node:fs/promises"
import { spawn } from "node:child_process"
import { join } from "node:path"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { createGunzip } from "node:zlib"
import type { AcpAgentSpec, AcpDownloadFile, AcpInstallRecipe } from "../../../shared/acp-agent-spec"
import { AcpBinaryError } from "./binary"
import { buildExtendedPath } from "../platform"
import { findCommandPath } from "../provider-connect/command-path"

type Algo = "sha256" | "sha512"

export function hashFile(path: string, algo: Algo): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash(algo)
    const stream = createReadStream(path)
    stream.on("data", (chunk) => hash.update(chunk))
    stream.on("end", () => resolve(hash.digest("hex")))
    stream.on("error", reject)
  })
}

function run(command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number }): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: options.cwd, env: options.env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true })
    let output = ""
    const collect = (chunk: Buffer) => { output = (output + chunk.toString()).slice(-4_000) }
    child.stdout.on("data", collect)
    child.stderr.on("data", collect)
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new AcpBinaryError("download-failed", "timed out")) }, options.timeoutMs)
    child.on("error", (error) => { clearTimeout(timer); reject(new AcpBinaryError("download-failed", error.message)) })
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, output }) })
  })
}

/** The integrity npm recorded in the lock for `pkg` (an install without a lock entry is not trusted). */
export function lockedIntegrity(lockJson: string, pkg: string): string | null {
  try {
    const lock = JSON.parse(lockJson) as { packages?: Record<string, { integrity?: unknown }> }
    const entry = lock.packages?.[`node_modules/${pkg}`]
    return typeof entry?.integrity === "string" ? entry.integrity : null
  } catch {
    return null
  }
}

async function installNpm(recipe: Extract<AcpInstallRecipe, { kind: "npm" }>, destDir: string): Promise<string> {
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: buildExtendedPath(process.env.PATH) }
  const npm = findCommandPath("npm", env.PATH)
  if (!npm) throw new AcpBinaryError("download-failed", "npm was not found")
  await mkdir(destDir, { recursive: true })
  await writeFile(join(destDir, "package.json"), JSON.stringify({ name: "gora-acp-agent", private: true }))
  env.npm_config_cache = join(destDir, ".npm-cache")
  const spec = `${recipe.pkg}@${recipe.version}`
  const result = await run(npm, ["install", spec, "--no-audit", "--no-fund", "--save-exact", "--loglevel=error"], { cwd: destDir, env, timeoutMs: 10 * 60_000 })
  if (result.code !== 0) throw new AcpBinaryError("download-failed", result.output.trim().split("\n").slice(-3).join(" "))
  let lock = ""
  try { lock = readFileSync(join(destDir, "package-lock.json"), "utf8") } catch { /* handled below */ }
  const integrity = lockedIntegrity(lock, recipe.pkg)
  if (integrity !== recipe.integrity) throw new AcpBinaryError("checksum", `${recipe.pkg}@${recipe.version} integrity differs from the pinned one`)
  await rm(join(destDir, ".npm-cache"), { recursive: true, force: true })
  const rel = join("node_modules", ".bin", recipe.bin)
  if (!existsSync(join(destDir, rel))) throw new AcpBinaryError("download-failed", `${recipe.bin} is not in the package`)
  return rel
}

async function download(url: string, to: string): Promise<void> {
  const response = await fetch(url, { signal: AbortSignal.timeout(15 * 60_000), redirect: "follow" })
  if (!response.ok || !response.body) throw new AcpBinaryError("download-failed", `HTTP ${response.status}`)
  await pipeline(Readable.fromWeb(response.body as never), createWriteStream(to))
}

async function checkHash(path: string, expected: { algo: Algo; value: string } | undefined, what: string): Promise<void> {
  if (!expected) return
  const actual = await hashFile(path, expected.algo)
  if (actual !== expected.value.toLowerCase()) throw new AcpBinaryError("checksum", `${what} ${expected.algo} differs from the pinned one`)
}

async function installDownload(recipe: Extract<AcpInstallRecipe, { kind: "download" }>, file: AcpDownloadFile, destDir: string): Promise<string> {
  if (!file.hash && !file.binaryHash) throw new AcpBinaryError("checksum", "no pinned hash")
  await mkdir(destDir, { recursive: true })
  const staging = join(destDir, ".download")
  const target = join(destDir, recipe.bin)
  try {
    await download(file.url, staging)
    await checkHash(staging, file.hash, "download")
    if (file.pack === "tar.gz") {
      const tar = findCommandPath("tar", buildExtendedPath(process.env.PATH))
      if (!tar || !file.member) throw new AcpBinaryError("download-failed", "tar is not available")
      const extracted = join(destDir, ".extract")
      await mkdir(extracted, { recursive: true })
      const result = await run(tar, ["-xzf", staging, "-C", extracted, file.member], { cwd: destDir, env: process.env, timeoutMs: 5 * 60_000 })
      if (result.code !== 0) throw new AcpBinaryError("download-failed", `unpack: ${result.output.trim().split("\n").slice(-2).join(" ")}`)
      await rename(join(extracted, file.member), target)
      await rm(extracted, { recursive: true, force: true })
    } else if (file.pack === "gz") {
      await pipeline(createReadStream(staging), createGunzip(), createWriteStream(target))
    } else {
      await rename(staging, target)
    }
    await checkHash(target, file.binaryHash, "binary")
    await chmod(target, 0o755)
    return recipe.bin
  } finally {
    await rm(staging, { force: true }).catch(() => undefined)
  }
}

/** Installs one pinned version into `destDir`; returns the executable's path relative to it. */
export async function installAcpBinary(spec: AcpAgentSpec, recipe: AcpInstallRecipe, destDir: string, platform = `${process.platform}-${process.arch}`): Promise<string> {
  try {
    if (recipe.kind === "npm") return await installNpm(recipe, destDir)
    const file = recipe.files[platform]
    if (!file) throw new AcpBinaryError("unsupported-platform", platform)
    return await installDownload(recipe, file, destDir)
  } catch (error) {
    await rm(destDir, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
}
