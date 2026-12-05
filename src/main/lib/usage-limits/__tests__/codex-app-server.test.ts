import { EventEmitter } from "node:events"
import { PassThrough } from "node:stream"
import type { ChildProcessWithoutNullStreams } from "node:child_process"
import { describe, expect, it } from "vitest"
import { isCodexSignedOutError, readCodexRateLimits } from "../codex-app-server"

/** A fake `codex app-server`: answers each request line with `respond(message)`. */
function fakeAppServer(respond: (message: any) => unknown[]) {
  const sent: any[] = []
  const child = new EventEmitter() as ChildProcessWithoutNullStreams
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  Object.assign(child, { stdin, stdout, stderr: new PassThrough(), kill: () => true })
  stdin.on("data", (chunk: Buffer) => {
    for (const line of chunk.toString("utf8").split("\n").filter(Boolean)) {
      const message = JSON.parse(line)
      sent.push(message)
      for (const reply of respond(message)) stdout.write(`${JSON.stringify(reply)}\n`)
    }
  })
  return { child, sent }
}

const options = (child: ChildProcessWithoutNullStreams) => ({ command: "codex", env: {}, clientVersion: "1.0.0", timeoutMs: 2000, spawnProcess: () => child })

describe("codex app-server rate limits", () => {
  it("initializes, then reads the rate limits and the account", async () => {
    const limits = { rateLimits: { limitId: "codex", primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 1794090000 } }, rateLimitsByLimitId: null }
    const { child, sent } = fakeAppServer((message) => {
      if (message.method === "initialize") return ["WARNING: not json", { method: "configWarning", params: {} }, { id: 1, result: { codexHome: "/home/.codex" } }]
      if (message.method === "account/rateLimits/read") return [{ id: 2, result: limits }]
      if (message.method === "account/read") return [{ id: 3, result: { account: { type: "chatgpt", email: "me@example.com", planType: "plus" } } }]
      return []
    })
    const reading = await readCodexRateLimits(options(child))
    expect(reading).toEqual({ rateLimits: limits, account: { type: "chatgpt", email: "me@example.com", planType: "plus" } })
    expect(sent.map((m) => m.method)).toEqual(["initialize", "initialized", "account/rateLimits/read", "account/read"])
    expect(sent[0].params.clientInfo).toMatchObject({ name: "gora-limits", version: "1.0.0" })
    expect(sent.every((m) => !("jsonrpc" in m))).toBe(true)
  })

  it("reports a signed-out CLI as such", async () => {
    const { child } = fakeAppServer((message) => {
      if (message.method === "initialize") return [{ id: 1, result: {} }]
      if (message.method === "account/rateLimits/read") return [{ id: 2, error: { code: -32600, message: "codex account authentication required to read rate limits" } }]
      return [{ id: 3, result: { account: null } }]
    })
    const error = await readCodexRateLimits(options(child)).catch((e: unknown) => e)
    expect(isCodexSignedOutError(error)).toBe(true)
  })

  it("gives up when the binary does not answer", async () => {
    const { child } = fakeAppServer(() => [])
    await expect(readCodexRateLimits({ ...options(child), timeoutMs: 50 })).rejects.toThrow(/did not answer/)
  })
})
