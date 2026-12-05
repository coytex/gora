/**
 * The webhook of the WhatsApp Cloud API: the GET handshake (verify token), the X-Hub-Signature-256 check (HMAC-SHA256
 * of the raw body with the app secret, constant-time compare) and the reading of a POST body into events. Pure
 * functions: no I/O, so every rule is unit-tested with signed payloads.
 */
import { createHmac, timingSafeEqual } from "node:crypto"

export const MAX_WEBHOOK_BYTES = 1024 * 1024

export function signBody(raw: Buffer | string, appSecret: string): string {
  return `sha256=${createHmac("sha256", appSecret).update(raw).digest("hex")}`
}

/** The header must be `sha256=<64 hex>` and equal the HMAC of the exact raw bytes. */
export function verifySignature(raw: Buffer | string, header: string | undefined, appSecret: string | null): boolean {
  if (!appSecret || !header || !/^sha256=[0-9a-f]{64}$/i.test(header)) return false
  const wanted = Buffer.from(signBody(raw, appSecret).toLowerCase())
  const given = Buffer.from(header.toLowerCase())
  return given.length === wanted.length && timingSafeEqual(given, wanted)
}

/** `GET` handshake: answer the challenge only when the mode is subscribe and the token matches. */
export function verifyChallenge(query: URLSearchParams, verifyToken: string | null): { status: number; body: string } {
  const given = Buffer.from(query.get("hub.verify_token") ?? "")
  const wanted = Buffer.from(verifyToken ?? "")
  const challenge = query.get("hub.challenge") ?? ""
  if (!verifyToken || query.get("hub.mode") !== "subscribe" || given.length !== wanted.length || !timingSafeEqual(given, wanted) || !/^[\w.-]{1,200}$/.test(challenge)) return { status: 403, body: "" }
  return { status: 200, body: challenge }
}

export interface WaCustomer { key: string; waId: string | null; userId: string | null; name: string; username: string | null }

export type WaEvent =
  | { kind: "message"; phoneNumberId: string; id: string; ts: number; customer: WaCustomer; text: string }
  | { kind: "echo"; phoneNumberId: string; id: string; ts: number; customerKey: string }
  | { kind: "status"; phoneNumberId: string; id: string; status: string; customerKey: string | null; errorCode: number | null }

const MAX_TEXT = 2000
type Json = Record<string, unknown>
const obj = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {})
const str = (value: unknown): string => (typeof value === "string" ? value : "")
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

const MEDIA = new Set(["image", "audio", "video", "document", "sticker", "location", "contacts"])

/** The text of an incoming message: its text or caption, or a marker for media (nothing is downloaded). null: not a customer message (reaction, system, unknown). */
export function messageText(message: Json): string | null {
  const type = str(message.type)
  if (type === "text") return str(obj(message.text).body).trim().slice(0, MAX_TEXT)
  if (type === "button") return str(obj(message.button).text).trim().slice(0, MAX_TEXT)
  if (type === "interactive") {
    const interactive = obj(message.interactive)
    return (str(obj(interactive.button_reply).title) || str(obj(interactive.list_reply).title)).trim().slice(0, MAX_TEXT)
  }
  if (MEDIA.has(type)) {
    const caption = str(obj(message[type]).caption).trim()
    return [`[${type}]`, caption].filter(Boolean).join(" ").slice(0, MAX_TEXT)
  }
  if (type === "unsupported") return "[unsupported]"
  return null
}

/** Every event of a webhook POST body (never throws; unknown shapes yield nothing). */
export function parseWebhook(body: unknown): WaEvent[] {
  const root = obj(body)
  if (root.object !== "whatsapp_business_account") return []
  const events: WaEvent[] = []
  for (const entry of arr(root.entry)) for (const change of arr(obj(entry).changes)) {
    const field = str(obj(change).field)
    const value = obj(obj(change).value)
    const phoneNumberId = str(obj(value.metadata).phone_number_id)
    if (!phoneNumberId) continue
    const contacts = arr(value.contacts).map(obj)
    if (field === "messages") {
      for (const raw of arr(value.messages)) {
        const message = obj(raw)
        const id = str(message.id)
        // Since the username rollout `from` may be missing: the business-scoped user id identifies the customer then.
        const waId = str(message.from) || null
        const userId = str(message.from_user_id) || null
        const key = waId ?? userId
        const text = messageText(message)
        if (!id || !key || text === null) continue
        const contact = contacts.find((item) => (waId && str(item.wa_id) === waId) || (userId && str(item.user_id) === userId)) ?? contacts[0] ?? {}
        const profile = obj(contact.profile)
        const seconds = Number(str(message.timestamp))
        events.push({ kind: "message", phoneNumberId, id, ts: Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0, text,
          customer: { key, waId, userId, name: str(profile.name).slice(0, 80), username: str(profile.username).slice(0, 80) || null } })
      }
      for (const raw of arr(value.statuses)) {
        const status = obj(raw)
        const id = str(status.id)
        const key = str(status.recipient_id) || str(status.recipient_user_id) || null
        const error = obj(arr(status.errors)[0])
        if (id) events.push({ kind: "status", phoneNumberId, id, status: str(status.status), customerKey: key, errorCode: typeof error.code === "number" ? error.code : null })
      }
    } else if (field === "smb_message_echoes") {
      for (const raw of arr(value.message_echoes)) {
        const echo = obj(raw)
        const id = str(echo.id)
        const key = str(echo.to) || str(echo.to_user_id)
        // An edit or a revoke of an earlier message is not the owner writing something new.
        if (!id || !key || str(echo.type) === "revoke" || str(echo.type) === "edit") continue
        const seconds = Number(str(echo.timestamp))
        events.push({ kind: "echo", phoneNumberId, id, ts: Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0, customerKey: key })
      }
    }
  }
  return events
}
