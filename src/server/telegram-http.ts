/**
 * `POST /telegram/<secretPath>`: Telegram's webhook (only in webhook mode). It is the one unauthenticated door of the
 * bot: the secret path and the `X-Telegram-Bot-Api-Secret-Token` header must both match what Gora registered, anything
 * else is 404 / 401 with an empty body. Updates are handed to the gateway and acknowledged at once.
 */
import type { IncomingMessage, ServerResponse } from "node:http"
import { getTelegramService } from "../main/lib/telegram/service"

export const TELEGRAM_HOOK_PREFIX = "/telegram"
const MAX_BODY_BYTES = 1024 * 1024

export function createTelegramWebhookHandler(service = getTelegramService) {
  return async (req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> => {
    const finish = (status: number) => { res.writeHead(status, { "content-type": "text/plain", "cache-control": "no-store" }); res.end() }
    const secretPath = pathname.slice(TELEGRAM_HOOK_PREFIX.length + 1)
    if (req.method !== "POST" || !secretPath || secretPath.includes("/")) return finish(404)
    const parts: Buffer[] = []
    let size = 0
    for await (const chunk of req) {
      size += (chunk as Buffer).length
      if (size > MAX_BODY_BYTES) return finish(413)
      parts.push(chunk as Buffer)
    }
    const header = req.headers["x-telegram-bot-api-secret-token"]
    finish(service().webhook(secretPath, Array.isArray(header) ? header[0] : header, Buffer.concat(parts).toString("utf8")))
  }
}
