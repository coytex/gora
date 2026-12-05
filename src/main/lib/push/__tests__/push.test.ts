import { afterEach, describe, expect, it, vi } from "vitest"
import { checkPushEndpoint, isPrivateAddress } from "../../../../shared/push-endpoint"
import { NewItemDetector, WakeDispatcher, type WakeTarget } from "../dispatcher"
import { sendWake } from "../wake"

describe("push endpoint validation", () => {
  it("accepts a public https endpoint", () => {
    expect(checkPushEndpoint("https://ntfy.example.org/upAbc123?x=1").ok).toBe(true)
  })
  it("refuses http, credentials, junk and long urls", () => {
    expect(checkPushEndpoint("http://ntfy.example.org/up")).toMatchObject({ ok: false, reason: "scheme" })
    expect(checkPushEndpoint("https://user:pw@ntfy.example.org/up")).toMatchObject({ ok: false, reason: "credentials" })
    expect(checkPushEndpoint("nonsense")).toMatchObject({ ok: false, reason: "invalid" })
    expect(checkPushEndpoint(42)).toMatchObject({ ok: false, reason: "invalid" })
    expect(checkPushEndpoint(`https://a.example.org/${"x".repeat(3000)}`)).toMatchObject({ ok: false, reason: "too-long" })
  })
  it("refuses loopback, private, link-local and internal names", () => {
    for (const url of [
      "https://localhost/up",
      "https://127.0.0.1/up",
      "https://10.1.2.3/up",
      "https://172.16.0.9/up",
      "https://192.168.1.5/up",
      "https://169.254.169.254/latest",
      "https://100.64.0.1/up",
      "https://[::1]/up",
      "https://[fd00::1]/up",
      "https://[fe80::1]/up",
      "https://[::ffff:10.0.0.1]/up",
      "https://gora-qa-ntfy/up",
      "https://nas.local/up",
    ]) {
      expect(checkPushEndpoint(url), url).toMatchObject({ ok: false, reason: "private" })
    }
    expect(isPrivateAddress("93.184.216.34")).toBe(false)
    expect(isPrivateAddress("2606:4700::1111")).toBe(false)
  })
  it("the QA switch allows a private address and plain http", () => {
    expect(checkPushEndpoint("http://gora-qa-ntfy:80/upQa", { allowPrivate: true }).ok).toBe(true)
    expect(checkPushEndpoint("https://10.0.0.2/up", { allowPrivate: true }).ok).toBe(true)
  })
})

describe("sending a wake-up", () => {
  const public1 = async () => ["93.184.216.34"]
  it("posts a content-free body and reports ok", async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 200 }))
    expect(await sendWake("https://ntfy.example.org/secretpath", { allowPrivate: false, fetchImpl: fetchImpl as never, resolve: public1, log: () => {} })).toBe("ok")
    const [, init] = fetchImpl.mock.calls[0] as unknown as [URL, RequestInit]
    expect(init.method).toBe("POST")
    expect(init.redirect).toBe("manual")
    expect(String(init.body)).not.toMatch(/[А-Яа-я]/)
  })
  it("a host that resolves to a private address is refused without a request", async () => {
    const fetchImpl = vi.fn()
    const result = await sendWake("https://sneaky.example.org/up", { allowPrivate: false, fetchImpl: fetchImpl as never, resolve: async () => ["10.0.0.4"], log: () => {} })
    expect(result).toBe("refused")
    expect(fetchImpl).not.toHaveBeenCalled()
  })
  it("404 and 410 mean gone, other codes and errors are failures, and the log never holds the path", async () => {
    const lines: string[] = []
    const log = (line: string) => lines.push(line)
    const reply = (status: number) => ({ allowPrivate: false, resolve: public1, log, fetchImpl: (async () => new Response(null, { status })) as never })
    expect(await sendWake("https://ntfy.example.org/secretpath", reply(410))).toBe("gone")
    expect(await sendWake("https://ntfy.example.org/secretpath", reply(404))).toBe("gone")
    expect(await sendWake("https://ntfy.example.org/secretpath", reply(500))).toBe("failed")
    expect(await sendWake("https://ntfy.example.org/secretpath", reply(302))).toBe("failed")
    const boom = async () => {
      throw new DOMException("timed out", "TimeoutError")
    }
    expect(await sendWake("https://ntfy.example.org/secretpath", { allowPrivate: false, resolve: public1, log, fetchImpl: boom as never })).toBe("failed")
    expect(lines.length).toBe(5)
    expect(lines.join("\n")).not.toContain("secretpath")
  })
})

describe("wake dispatcher", () => {
  afterEach(() => vi.useRealTimers())
  const targets: WakeTarget[] = [
    { deviceId: "live", endpoint: "https://p.example.org/a" },
    { deviceId: "away", endpoint: "https://p.example.org/b" },
    { deviceId: "dead", endpoint: "https://p.example.org/c" },
  ]
  const make = (send: (endpoint: string) => Promise<"ok" | "gone" | "failed" | "refused">, drop = vi.fn()) => {
    const dispatcher = new WakeDispatcher({ targets: () => targets, isLive: (id) => id === "live", send, drop }, 1000)
    return { dispatcher, drop }
  }

  it("a burst of requests is one push to each device that is not live", async () => {
    vi.useFakeTimers()
    const send = vi.fn(async () => "ok" as const)
    const { dispatcher } = make(send)
    dispatcher.request()
    dispatcher.request()
    await vi.advanceTimersByTimeAsync(500)
    dispatcher.request()
    expect(send).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(600)
    await dispatcher.idle()
    expect(send.mock.calls.map((call) => (call as unknown[])[0]).sort()).toEqual(["https://p.example.org/b", "https://p.example.org/c"])
    dispatcher.request()
    await vi.advanceTimersByTimeAsync(1100)
    await dispatcher.idle()
    expect(send).toHaveBeenCalledTimes(4)
  })

  it("never sends to a device that is subscribed live", async () => {
    const send = vi.fn(async () => "ok" as const)
    await make(send).dispatcher.flush()
    expect(send).not.toHaveBeenCalledWith("https://p.example.org/a")
  })

  it("drops an endpoint the push server reports as gone, keeps the others, and does not retry", async () => {
    const send = vi.fn(async (endpoint: string) => (endpoint.endsWith("/c") ? ("gone" as const) : ("failed" as const)))
    const { dispatcher, drop } = make(send)
    await dispatcher.flush()
    expect(drop).toHaveBeenCalledTimes(1)
    expect(drop).toHaveBeenCalledWith("dead")
    expect(send).toHaveBeenCalledTimes(2)
  })
})

describe("new item detector", () => {
  it("the first list is a baseline, only an unseen id is news", () => {
    const detector = new NewItemDetector()
    expect(detector.observe(["a", "b"])).toBe(false)
    expect(detector.observe(["a", "b"])).toBe(false)
    expect(detector.observe(["a"])).toBe(false)
    expect(detector.observe(["a", "c"])).toBe(true)
    detector.reset()
    expect(detector.observe(["z"])).toBe(false)
  })
})
