/**
 * `GET /installer/image-info` and `GET /installer/image` of the headless server: its own image, streamed as a
 * gzipped `docker save`, so a second server can be installed from this one (the desktop downloads it through the
 * authenticated tunnel and uploads it to the new host).
 *
 * Owner devices only: the prefix has no rule in DEVICE_HTTP_PATH_RULES (every other role is refused before the handler
 * runs) and the handler checks the role again. The image reference comes from `GORA_IMAGE` (the installer writes it into the
 * server's env file) or, when that is empty, from the running container itself; a server without a docker CLI that can read that image answers `available: false`.
 */
import { spawn } from "node:child_process"
import { hostname as osHostname } from "node:os"
import type { IncomingMessage, ServerResponse } from "node:http"
import { createGzip } from "node:zlib"
import { isOwnerRole } from "../shared/device-roles"
import type { ReservedPathHandler } from "./http"

export const SERVER_IMAGE_PREFIX = "/installer"
const REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._\-/:@]{0,255}$/

export type ImageUnavailableReason = "no-ref" | "no-docker" | "no-image"

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": String(Buffer.byteLength(payload)), "Cache-Control": "no-store" })
  res.end(payload)
}

/** Run `docker <args>`; resolves the exit code, or null when the docker CLI cannot be started. */
function dockerExit(args: string[], timeoutMs: number): Promise<number | null> {
  return new Promise((resolve) => {
    const child = spawn("docker", args, { stdio: "ignore" })
    const timer = setTimeout(() => { child.kill("SIGKILL"); resolve(null) }, timeoutMs)
    child.once("error", () => { clearTimeout(timer); resolve(null) })
    child.once("exit", (code) => { clearTimeout(timer); resolve(code) })
  })
}

/** `docker inspect --format {{.Config.Image}} <this container>`: the reference of the image this very server runs from. */
function selfImageRef(hostname: string): Promise<string> {
  return new Promise((resolve) => {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(hostname)) return resolve("")
    const child = spawn("docker", ["inspect", "--format", "{{.Config.Image}}", hostname], { stdio: ["ignore", "pipe", "ignore"] })
    let out = ""
    const timer = setTimeout(() => { child.kill("SIGKILL"); resolve("") }, 6000)
    child.stdout?.on("data", (chunk: Buffer) => { out += chunk.toString() })
    child.once("error", () => { clearTimeout(timer); resolve("") })
    child.once("exit", (code) => { clearTimeout(timer); resolve(code === 0 ? out.trim() : "") })
  })
}

/** `docker image inspect --format {{.Id}}`: the content id of the image, sent so the receiving side can compare it after `docker load`. */
function imageId(ref: string): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn("docker", ["image", "inspect", "--format", "{{.Id}}", ref], { stdio: ["ignore", "pipe", "ignore"] })
    let out = ""
    const timer = setTimeout(() => { child.kill("SIGKILL"); resolve("") }, 8000)
    child.stdout?.on("data", (chunk: Buffer) => { out += chunk.toString() })
    child.once("error", () => { clearTimeout(timer); resolve("") })
    child.once("exit", () => { clearTimeout(timer); resolve(out.trim()) })
  })
}

export interface ServerImageOptions {
  env?: NodeJS.ProcessEnv
  /** Test seam: the reference of the image of the running container, used when GORA_IMAGE is not set. */
  selfRef?: () => Promise<string>
  /** Test seam: the content id of the image (`sha256:...`). */
  imageId?: (ref: string) => Promise<string>
  /** Test seam: the docker exit code for `image inspect`. */
  inspect?: (ref: string) => Promise<number | null>
  /** Test seam: `docker save <ref>` as a child process. */
  save?: (ref: string) => ReturnType<typeof spawn>
  log?: (message: string) => void
}

export function createServerImageHandler(options: ServerImageOptions = {}): ReservedPathHandler {
  const env = options.env ?? process.env
  const inspect = options.inspect ?? ((ref: string) => dockerExit(["image", "inspect", ref], 8000))
  const save = options.save ?? ((ref: string) => spawn("docker", ["save", ref], { stdio: ["ignore", "pipe", "ignore"] }))
  const log = options.log ?? ((message: string) => console.log(message))
  const selfRef = options.selfRef ?? (() => selfImageRef(env.HOSTNAME ?? osHostname()))
  const idOf = options.imageId ?? imageId
  /** One image stream at a time: each is a multi-GB `docker save` plus gzip inside the server process. */
  let streaming = false

  async function availability(): Promise<{ available: true; ref: string; id?: string } | { available: false; reason: ImageUnavailableReason }> {
    // GORA_IMAGE when the installer wrote it; otherwise the image this container was started from.
    const ref = env.GORA_IMAGE?.trim() || (await selfRef())
    if (!ref || !REF_PATTERN.test(ref)) return { available: false, reason: "no-ref" }
    const code = await inspect(ref)
    if (code === null) return { available: false, reason: "no-docker" }
    if (code !== 0) return { available: false, reason: "no-image" }
    const id = await idOf(ref)
    return id ? { available: true, ref, id } : { available: true, ref }
  }

  return async (req: IncomingMessage, res: ServerResponse, pathname: string, caller) => {
    if (!caller || !isOwnerRole(caller.role)) {
      sendJson(res, 403, { error: "forbidden", message: "Only an owner device may read the server image" })
      return
    }
    if (req.method !== "GET") {
      sendJson(res, 405, { error: "method_not_allowed" })
      return
    }
    const path = pathname.replace(/\/+$/, "")
    if (path === `${SERVER_IMAGE_PREFIX}/image-info`) {
      sendJson(res, 200, await availability())
      return
    }
    if (path !== `${SERVER_IMAGE_PREFIX}/image`) {
      sendJson(res, 404, { error: "not_found" })
      return
    }
    const found = await availability()
    if (!found.available) {
      sendJson(res, 409, { error: "image_unavailable", reason: found.reason })
      return
    }
    if (streaming) {
      sendJson(res, 429, { error: "busy", message: "The server image is already being sent" })
      return
    }
    const child = save(found.ref)
    if (!child.stdout) {
      sendJson(res, 500, { error: "internal_error" })
      return
    }
    log(`[server] streaming the server image ${found.ref} to a device`)
    streaming = true
    res.writeHead(200, { "Content-Type": "application/gzip", "Cache-Control": "no-store", "X-Gora-Image-Ref": found.ref, ...(found.id ? { "X-Gora-Image-Id": found.id } : {}) })
    const gzip = createGzip({ level: 1 })
    let finished = false
    const release = () => { streaming = false }
    res.once("close", release)
    const stop = () => { if (!finished) { finished = true; child.kill("SIGKILL"); gzip.destroy() } }
    req.once("close", () => { if (!res.writableEnded) stop() })
    child.once("error", () => { if (!finished) { finished = true; res.destroy() } })
    child.once("exit", (code) => {
      // A failed `docker save` must not end like a complete file: cut the connection so the client sees an error.
      if (code !== 0 && !finished) { finished = true; gzip.destroy(); res.destroy() }
    })
    child.stdout.pipe(gzip).pipe(res)
  }
}
