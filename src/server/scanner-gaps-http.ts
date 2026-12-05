/**
 * `POST /v1/scanner-gaps` and `POST /v1/scanner-gaps/example`: what customer installs report (see
 * `src/main/lib/structure/scanner-gaps-upstream.ts`). Public, no token: the route does not exist (404) unless
 * `GORA_ACCEPT_SCANNER_GAPS=1`, so a customer install never accepts reports. Bodies above 64 KB are refused.
 */
import type { IncomingMessage, ServerResponse } from "node:http"
import type { KvSqlite } from "../main/lib/db/kv"
import { acceptsScannerGaps, createReceiver, type Receiver } from "../main/lib/structure/scanner-gaps-receiver"
import { SCANNER_GAPS_EXAMPLE_PATH, SCANNER_GAPS_MAX_BODY, SCANNER_GAPS_PATH } from "../shared/structure-gaps"

export function isScannerGapsPath(pathname: string): boolean {
  return pathname === SCANNER_GAPS_PATH || pathname === SCANNER_GAPS_EXAMPLE_PATH
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": String(Buffer.byteLength(payload)), "Cache-Control": "no-store", ...headers })
  res.end(payload)
}

const privateAddress = (a: string) => /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|fc|fd)/i.test(a.replace(/^::ffff:/, ""))

/** The caller's address; a proxy's `X-Forwarded-For` counts only when the connection itself comes from a private address. */
function clientIp(req: IncomingMessage): string {
  const remote = req.socket.remoteAddress ?? "unknown"
  const fwd = req.headers["x-forwarded-for"]
  const first = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(",")[0]?.trim()
  return privateAddress(remote) && first ? first : remote
}

async function readBody(req: IncomingMessage, max: number): Promise<string | null> {
  const declared = Number(req.headers["content-length"])
  if (Number.isFinite(declared) && declared > max) return null
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const b = chunk as Buffer
    size += b.length
    if (size > max) return null
    chunks.push(b)
  }
  return Buffer.concat(chunks).toString("utf8")
}

export function createScannerGapsHandler(options: { env?: NodeJS.ProcessEnv; sqlite?: KvSqlite; receiver?: Receiver } = {}) {
  const receiver = options.receiver ?? createReceiver({ sqlite: options.sqlite })
  return async (req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> => {
    if (!acceptsScannerGaps(options.env) || !isScannerGapsPath(pathname)) { sendJson(res, 404, { error: "not_found" }); return }
    if (req.method !== "POST") { sendJson(res, 405, { error: "method_not_allowed" }, { Allow: "POST" }); return }
    if (!/^application\/json\b/i.test(String(req.headers["content-type"] ?? ""))) { sendJson(res, 415, { error: "unsupported_media_type" }); return }
    const body = await readBody(req, SCANNER_GAPS_MAX_BODY)
    if (body === null) { sendJson(res, 413, { error: "payload_too_large" }, { Connection: "close" }); return }
    let json: unknown
    try { json = JSON.parse(body) } catch { sendJson(res, 400, { error: "invalid_json" }); return }
    const ip = clientIp(req)
    const result = pathname === SCANNER_GAPS_EXAMPLE_PATH ? receiver.example(json, ip) : receiver.patterns(json, ip)
    if (result.ok) { sendJson(res, 200, { ok: true, accepted: result.accepted }); return }
    sendJson(res, result.status, { error: result.error }, result.retryAfter ? { "Retry-After": String(result.retryAfter) } : {})
  }
}
