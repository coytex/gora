/**
 * A small client of the WhatsApp Cloud API (Meta Graph API): send a text or an approved template, mark a message as
 * read with the typing indicator, look up the phone number and a template. The access token is read per call from the
 * vault through `token()` and only goes into the Authorization header: it is never put into an error, a URL or a log.
 */
export class GraphError extends Error {
  constructor(readonly status: number, readonly code: number | null, message: string) { super(message) }
}

/** WhatsApp's code for «the customer service window is closed» (re-engagement message). */
export const CODE_WINDOW_CLOSED = 131047

export type Recipient = { to: string } | { recipient: string }

export interface WaApi {
  sendText(to: Recipient, body: string): Promise<{ id: string }>
  sendTemplate(to: Recipient, template: { name: string; language: string }): Promise<{ id: string }>
  markReadTyping(messageId: string): Promise<void>
  phoneInfo(): Promise<{ displayPhoneNumber: string; verifiedName: string }>
  template(name: string, language: string): Promise<{ name: string; status: string; category: string; language: string } | null>
}

export interface WaApiOptions {
  token: () => string | null
  phoneNumberId: string
  wabaId: string
  version: string
  baseUrl?: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

export class WhatsAppApi implements WaApi {
  constructor(private readonly options: WaApiOptions) {}

  private async request<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    const token = this.options.token()
    if (!token) throw new GraphError(0, null, "no access token")
    const base = (this.options.baseUrl ?? "https://graph.facebook.com").replace(/\/+$/, "")
    let response: Response
    try {
      response = await (this.options.fetchImpl ?? fetch)(`${base}/${this.options.version}/${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 15_000),
      })
    } catch { throw new GraphError(0, null, "network") }
    const text = await response.text().catch(() => "")
    let json: Record<string, unknown> = {}
    try { json = text ? (JSON.parse(text) as Record<string, unknown>) : {} } catch { /* not JSON */ }
    if (!response.ok) {
      const error = (json.error ?? {}) as { code?: unknown; message?: unknown }
      throw new GraphError(response.status, typeof error.code === "number" ? error.code : null, typeof error.message === "string" ? error.message.slice(0, 200) : `HTTP ${response.status}`)
    }
    return json as T
  }

  private async send(payload: Record<string, unknown>): Promise<{ id: string }> {
    const result = await this.request<{ messages?: Array<{ id?: string }> }>("POST", `${this.options.phoneNumberId}/messages`, { messaging_product: "whatsapp", recipient_type: "individual", ...payload })
    const id = result.messages?.[0]?.id
    if (!id) throw new GraphError(200, null, "no message id in the answer")
    return { id }
  }

  sendText(to: Recipient, body: string) { return this.send({ ...to, type: "text", text: { preview_url: false, body } }) }

  sendTemplate(to: Recipient, template: { name: string; language: string }) {
    return this.send({ ...to, type: "template", template: { name: template.name, language: { code: template.language } } })
  }

  async markReadTyping(messageId: string): Promise<void> {
    await this.request("POST", `${this.options.phoneNumberId}/messages`, { messaging_product: "whatsapp", status: "read", message_id: messageId, typing_indicator: { type: "text" } })
  }

  async phoneInfo() {
    const result = await this.request<{ display_phone_number?: string; verified_name?: string }>("GET", `${this.options.phoneNumberId}?fields=display_phone_number,verified_name`)
    return { displayPhoneNumber: result.display_phone_number ?? "", verifiedName: result.verified_name ?? "" }
  }

  async template(name: string, language: string) {
    if (!this.options.wabaId) throw new GraphError(0, null, "no WABA id")
    const result = await this.request<{ data?: Array<{ name?: string; status?: string; category?: string; language?: string }> }>("GET", `${this.options.wabaId}/message_templates?name=${encodeURIComponent(name)}&fields=name,status,category,language&limit=20`)
    const found = (result.data ?? []).find((item) => item.name === name && (item.language ?? "").toLowerCase() === language.toLowerCase())
    return found ? { name, status: String(found.status ?? ""), category: String(found.category ?? ""), language: String(found.language ?? "") } : null
  }
}
