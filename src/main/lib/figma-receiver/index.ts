/**
 * The loopback door of the Gora Export Figma plugin. Started by the owner from the canvas («Импорт из Figma», «Через плагин»), it
 * listens on 127.0.0.1 only, shows a one-time code, takes ONE upload and closes. The plugin's iframe sends `Origin: null`, so the
 * origin proves nothing: what lets an upload in is the code (header, never the URL), a Host check against DNS rebinding, a refusal
 * of any real web origin, a size cap, five wrong codes then the door closes, and a ten minute lifetime.
 */
import { createHash, randomInt, timingSafeEqual } from "node:crypto"
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import {
  FIGMA_CODE_HEADER, FIGMA_MAX_UPLOAD_BYTES, FIGMA_MAX_WRONG_CODES, FIGMA_RECEIVER_BASE, FIGMA_RECEIVER_PORTS, FIGMA_RECEIVER_TTL_MS,
  type FigmaReceived, type FigmaReceiverClosed, type FigmaReceiverStarted, type FigmaReceivedFile,
} from "../../../shared/figma-import"

/** No 0/O/1/I/L: the owner reads the code off a screen and types it into Figma. */
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
export const newCode = (length = 8): string => Array.from({ length }, () => ALPHABET[randomInt(ALPHABET.length)]).join("")
const digest = (s: string) => createHash("sha256").update(s).digest()
export const codesMatch = (a: string, b: string): boolean => timingSafeEqual(digest(a), digest(b))

const HASH = /^[A-Za-z0-9_-]{1,64}$/
const MEDIA_EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" }

export class ReceiverRejection extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

/** Splits a plugin file: base64 images and renders become files, the JSON keeps a `file` path where the text was. */
export function splitExport(text: string): FigmaReceived {
  let raw: { document?: { type?: unknown; children?: unknown }; name?: unknown; gora?: { images?: Record<string, Record<string, unknown>>; renders?: Record<string, Record<string, unknown>> } }
  // i18n-ignore: the texts below are protocol answers; the plugin shows its own words
  try { raw = JSON.parse(text) } catch { throw new ReceiverRejection(400, "not JSON") }
  if (!raw || typeof raw !== "object" || !raw.document || raw.document.type !== "DOCUMENT" || !Array.isArray(raw.document.children)) throw new ReceiverRejection(400, "no document: not a Gora Export file") // i18n-ignore
  const media: FigmaReceivedFile[] = []
  const take = (table: Record<string, Record<string, unknown>> | undefined, dir: "media" | "renders") => {
    if (!table || typeof table !== "object") return 0
    let n = 0
    for (const [key, meta] of Object.entries(table)) {
      if (!meta || typeof meta !== "object") continue
      // `file` and `path` are ours to write: whatever the sender put there is dropped, so a later reader never follows a sender's path
      delete meta.file
      delete meta.path
      if (typeof meta.base64 !== "string") continue
      const id = key.replace(/[^A-Za-z0-9_-]+/g, "-")
      if (!HASH.test(id)) throw new ReceiverRejection(400, "bad image name") // i18n-ignore
      const ext = dir === "renders" ? "png" : MEDIA_EXT[String(meta.mimeType)] ?? "bin"
      const bytes = Buffer.from(meta.base64, "base64")
      const path = `${dir}/${id}.${ext}`
      media.push({ path, bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) })
      delete meta.base64
      meta.file = path
      n++
    }
    return n
  }
  const images = take(raw.gora?.images, "media")
  take(raw.gora?.renders, "renders")
  let frames = 0
  for (const page of raw.document.children as Array<{ children?: Array<{ type?: string }> }>) for (const c of page.children ?? []) if (c.type === "FRAME" || c.type === "COMPONENT" || c.type === "COMPONENT_SET") frames++
  return { name: typeof raw.name === "string" ? raw.name.slice(0, 200) : "Figma", json: JSON.stringify(raw), media, bytes: Buffer.byteLength(text), frames, images }
}

export interface FigmaReceiverOptions {
  ports?: readonly number[]
  maxBytes?: number
  ttlMs?: number
  maxWrongCodes?: number
  onReceived(payload: FigmaReceived): void
  onClosed?(reason: FigmaReceiverClosed): void
}

export interface FigmaReceiver { start(): Promise<FigmaReceiverStarted>; stop(reason?: FigmaReceiverClosed): void; readonly running: boolean }

export function createFigmaReceiver(options: FigmaReceiverOptions): FigmaReceiver {
  const ports = options.ports ?? FIGMA_RECEIVER_PORTS
  const maxBytes = options.maxBytes ?? FIGMA_MAX_UPLOAD_BYTES
  const ttl = options.ttlMs ?? FIGMA_RECEIVER_TTL_MS
  const maxWrong = options.maxWrongCodes ?? FIGMA_MAX_WRONG_CODES
  let server: Server | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let code = ""
  let port = 0
  let wrong = 0
  let used = false
  /** True while the upload's answer is being written: closing then waits for the answer to flush. */
  let lingering = false

  const close = (reason: FigmaReceiverClosed) => {
    if (!server) return
    const s = server
    server = null
    if (timer) clearTimeout(timer)
    timer = null
    code = ""
    s.close()
    // let a response in flight finish (the plugin must see its 200), then drop what is left
    if (lingering) setTimeout(() => s.closeAllConnections?.(), 1500).unref?.()
    else s.closeAllConnections?.()
    options.onClosed?.(reason)
  }

  const cors = (res: ServerResponse) => {
    // Figma's docs: a plugin iframe (origin null) is let through only by `Access-Control-Allow-Origin: *`. The code is the key, not the origin.
    res.setHeader("Access-Control-Allow-Origin", "*")
    res.setHeader("Access-Control-Allow-Headers", `content-type, ${FIGMA_CODE_HEADER}`)
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
    res.setHeader("Access-Control-Allow-Private-Network", "true")
    res.setHeader("Access-Control-Max-Age", "60")
  }
  const send = (res: ServerResponse, status: number, body: unknown) => {
    cors(res)
    res.statusCode = status
    res.setHeader("content-type", "application/json")
    res.setHeader("cache-control", "no-store")
    res.end(JSON.stringify(body))
  }

  const hostOk = (req: IncomingMessage) => {
    const host = (req.headers.host ?? "").toLowerCase()
    return host === `127.0.0.1:${port}` || host === `localhost:${port}` || host === `[::1]:${port}`
  }
  const originOk = (req: IncomingMessage) => {
    const origin = req.headers.origin
    return origin === undefined || origin === "null"
  }

  async function readBody(req: IncomingMessage): Promise<Buffer> {
    const declared = Number(req.headers["content-length"] ?? 0)
    if (declared > maxBytes) throw new ReceiverRejection(413, "too large") // i18n-ignore
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of req) {
      size += (chunk as Buffer).length
      if (size > maxBytes) throw new ReceiverRejection(413, "too large") // i18n-ignore
      chunks.push(chunk as Buffer)
    }
    return Buffer.concat(chunks)
  }

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    try {
      if (!hostOk(req) || !originOk(req)) return send(res, 403, { error: "forbidden" })
      const url = new URL(req.url ?? "/", "http://127.0.0.1")
      if (req.method === "OPTIONS") { cors(res); res.statusCode = 204; return void res.end() }
      if (req.method === "GET" && url.pathname === `${FIGMA_RECEIVER_BASE}/ping`) {
        // With a code: also says whether it fits, so the plugin can refuse a wrong code before it exports. A wrong code counts like on upload.
        const asked = req.headers[FIGMA_CODE_HEADER]
        if (asked === undefined || String(asked) === "") return send(res, 200, { app: "gora", ready: !used })
        const fits = !used && codesMatch(String(asked).toUpperCase().replace(/[^A-Z0-9]/g, ""), code)
        if (!fits) { wrong++; send(res, 200, { app: "gora", ready: !used, codeOk: false }); if (wrong >= maxWrong) close("too_many_attempts"); return }
        return send(res, 200, { app: "gora", ready: true, codeOk: true })
      }
      if (req.method !== "POST" || url.pathname !== `${FIGMA_RECEIVER_BASE}/upload`) return send(res, 404, { error: "not found" })
      if (used) return send(res, 403, { error: "already used" })
      const given = String(req.headers[FIGMA_CODE_HEADER] ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "")
      if (!given || !codesMatch(given, code)) {
        wrong++
        send(res, 401, { error: "wrong code" })
        if (wrong >= maxWrong) close("too_many_attempts")
        return
      }
      if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) return send(res, 415, { error: "JSON expected" })
      used = true
      let received: FigmaReceived
      try {
        received = splitExport((await readBody(req)).toString("utf8"))
      } catch (error) {
        used = false
        throw error
      }
      lingering = true
      send(res, 200, { ok: true, frames: received.frames, images: received.images })
      options.onReceived(received)
      close("received")
      lingering = false
    } catch (error) {
      if (error instanceof ReceiverRejection) { if (!res.headersSent) send(res, error.status, { error: error.message }); req.resume(); return }
      if (!res.headersSent) send(res, 500, { error: "error" })
    }
  }

  return {
    get running() { return server !== null },
    async start() {
      close("stopped")
      code = newCode()
      wrong = 0
      used = false
      let lastError: unknown
      for (const candidate of ports) {
        const s = createServer((req, res) => void handle(req, res))
        try {
          await new Promise<void>((resolve, reject) => { s.once("error", reject); s.listen(candidate, "127.0.0.1", () => { s.off("error", reject); resolve() }) })
        } catch (error) { lastError = error; continue }
        server = s
        port = (s.address() as AddressInfo).port
        s.on("error", () => close("error"))
        timer = setTimeout(() => close("expired"), ttl)
        timer.unref?.()
        return { port, code: `${code.slice(0, 4)}-${code.slice(4)}`, expiresAt: Date.now() + ttl }
      }
      throw new Error(`Ports ${ports.join(", ")} are busy: ${lastError instanceof Error ? lastError.message : "cannot listen"}`) // i18n-ignore
    },
    stop(reason = "stopped") { close(reason) },
  }
}
