/**
 * `/whatsapp/webhook`: Meta's webhook for WhatsApp Business. `GET` is the handshake (verify token), `POST` carries the
 * events and must be signed (X-Hub-Signature-256 with the app secret): an unsigned or wrongly signed request is 401 and
 * is never read. The body is capped; events are acknowledged at once and handled afterwards.
 */
import type { IncomingMessage, ServerResponse } from "node:http"
import { MAX_WEBHOOK_BYTES } from "../main/lib/business/channels/whatsapp/webhook"
import { getTelegramService } from "../main/lib/telegram/service"

export const WHATSAPP_HOOK_PREFIX = "/whatsapp"

export function createWhatsAppWebhookHandler(service = () => getTelegramService().whatsapp) {
  return async (req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> => {
    const finish = (status: number, body = "") => { res.writeHead(status, { "content-type": "text/plain", "cache-control": "no-store" }); res.end(body) }
    if (pathname !== `${WHATSAPP_HOOK_PREFIX}/webhook`) return finish(404)
    if (req.method === "GET") {
      const result = service().webhookVerify(new URL(req.url ?? "", "http://localhost").searchParams)
      return finish(result.status, result.body)
    }
    if (req.method !== "POST") return finish(405)
    const parts: Buffer[] = []
    let size = 0
    for await (const chunk of req) {
      size += (chunk as Buffer).length
      if (size > MAX_WEBHOOK_BYTES) return finish(413)
      parts.push(chunk as Buffer)
    }
    const header = req.headers["x-hub-signature-256"]
    finish(service().webhookReceive(Buffer.concat(parts), Array.isArray(header) ? header[0] : header))
  }
}
