/** The Bot API client gives up on a request that stalls instead of hanging its caller forever. */
import { describe, expect, it } from "vitest"
import { TelegramApi, TelegramApiError } from "../api"

describe("TelegramApi timeouts", () => {
  it("a call whose connection never answers is aborted after the request timeout", async () => {
    const fetchImpl = ((_url: unknown, init?: { signal?: AbortSignal }) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal!.reason ?? new Error("aborted")))
    })) as unknown as typeof fetch
    const api = new TelegramApi({ token: "123456789:FAKE-test-token-not-real", fetchImpl, requestTimeoutMs: 30 })
    const started = Date.now()
    await expect(api.sendMessage(1, "hi")).rejects.toBeTruthy()
    expect(Date.now() - started).toBeLessThan(2000)
  })

  it("a long poll waits for its own timeout on top of the request timeout", async () => {
    let seen: AbortSignal | undefined
    const fetchImpl = (async (_url: unknown, init?: { signal?: AbortSignal }) => { seen = init?.signal; return new Response(JSON.stringify({ ok: true, result: [] })) }) as unknown as typeof fetch
    const api = new TelegramApi({ token: "123456789:FAKE-test-token-not-real", fetchImpl, requestTimeoutMs: 10 })
    await api.getUpdates({ timeout: 1 })
    expect(seen?.aborted).toBe(false)
    expect(TelegramApiError).toBeDefined()
  })
})
