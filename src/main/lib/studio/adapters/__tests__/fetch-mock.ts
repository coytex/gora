/** A fetch for adapter tests: records every request and answers from a handler (never touches the network). */
export interface Recorded {
  url: string
  method: string
  headers: Record<string, string>
  /** The JSON body, when there was one. */
  body: unknown
  form: FormData | null
}

export type Answer = Response | { status?: number; json?: unknown; headers?: Record<string, string> } | Error

export function mockFetch(handler: (request: Recorded) => Answer) {
  const calls: Recorded[] = []
  const impl = (async (input: URL | string, init?: RequestInit) => {
    const headers: Record<string, string> = {}
    new Headers(init?.headers).forEach((value, name) => { headers[name.toLowerCase()] = value })
    const body = init?.body
    const recorded: Recorded = {
      url: String(input), method: init?.method ?? "GET", headers,
      body: typeof body === "string" ? JSON.parse(body) : null,
      form: body instanceof FormData ? body : null,
    }
    calls.push(recorded)
    const answer = handler(recorded)
    if (answer instanceof Error) throw answer
    if (answer instanceof Response) return answer
    return new Response(JSON.stringify(answer.json ?? {}), { status: answer.status ?? 200, headers: { "content-type": "application/json", ...answer.headers } })
  }) as typeof fetch
  return { fetch: impl, calls }
}

export const PNG_BYTES = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 7)])
export const KEY = "sk-test-key-0123456789"
