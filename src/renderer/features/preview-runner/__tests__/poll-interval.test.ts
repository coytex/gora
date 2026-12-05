import { describe, expect, it } from "vitest"
import type { PreviewRunnerPhase, PreviewRunnerStatus } from "../../../../shared/preview-runner"
import { QueryClient, QueryObserver } from "@tanstack/query-core"
import { portsPollInterval, portsRefetchInterval, runnerPollInterval, runnerRefetchInterval, type PollBackoff } from "../poll-interval"

const data = (phase: PreviewRunnerPhase) => ({ phase }) as PreviewRunnerStatus

describe("status polling", () => {
  it("is fast while a start is in flight, slower when running or idle", () => {
    expect(runnerPollInterval({ status: "success", data: data("installing") })).toBe(1_000)
    expect(runnerPollInterval({ status: "success", data: data("running") })).toBe(15_000)
    expect(runnerPollInterval({ status: "success", data: data("failed") })).toBe(8_000)
    expect(runnerPollInterval({ status: "pending" })).toBe(8_000)
  })

  it("a failed poll does not end the polling: a flaky network must not freeze the panel in «starting»", () => {
    expect(runnerPollInterval({ status: "error", error: new Error("Failed to fetch"), data: data("waiting") })).toBe(10_000)
    expect(runnerPollInterval({ status: "error", error: { data: { code: "INTERNAL_SERVER_ERROR" } } })).toBe(10_000)
    expect(runnerPollInterval({ status: "error", error: { data: { code: "NOT_FOUND" } } })).toBe(10_000)
  })

  it("only a forbidden answer (a role without the projects area) stops it", () => {
    expect(runnerPollInterval({ status: "error", error: { data: { code: "FORBIDDEN" } } })).toBe(false)
  })
})

describe("backoff", () => {
  it("the status poll doubles its wait on every quiet poll up to a minute; a busy start stays fast", () => {
    const idle = data("idle")
    expect([0, 1, 2, 3, 4, 5].map((n) => runnerPollInterval({ status: "success", data: idle }, n))).toEqual([8_000, 16_000, 32_000, 60_000, 60_000, 60_000])
    expect(runnerPollInterval({ status: "success", data: data("running") }, 2)).toBe(60_000)
    expect(runnerPollInterval({ status: "success", data: data("installing") }, 9)).toBe(1_000)
    expect(runnerPollInterval({ status: "error", error: new Error("x") }, 1)).toBe(20_000)
  })

  it("the ports poll goes 3 s, 6 s, 12 s, 24 s and then holds at 30 s", () => {
    expect([0, 1, 2, 3, 4, 20].map(portsPollInterval)).toEqual([3_000, 6_000, 12_000, 24_000, 30_000, 30_000])
  })
})

describe("refetchInterval wiring (real QueryObserver: the callback also runs on every setOptions)", () => {
  const newBackoff = (): PollBackoff => ({ seen: 0, count: 0 })

  it("re-renders do not advance the ports backoff; only finished polls do", async () => {
    const client = new QueryClient()
    const backoff = newBackoff()
    const seen: Array<number | false | undefined> = []
    const options = () => ({
      queryKey: ["ports"],
      queryFn: async () => ({ ports: [] }),
      retry: false,
      refetchInterval: (query: any) => {
        const ms = portsRefetchInterval(backoff, query.state, true)
        seen.push(ms)
        return ms
      },
    })
    const observer = new QueryObserver(client, options())
    const unsubscribe = observer.subscribe(() => {})
    // Ten "renders" before the first poll finishes.
    for (let i = 0; i < 10; i++) observer.setOptions(options())
    expect(backoff.count).toBe(0)
    expect(new Set(seen)).toEqual(new Set([3_000]))
    await observer.refetch()
    for (let i = 0; i < 10; i++) observer.setOptions(options())
    expect(backoff.count).toBe(1)
    expect(seen.at(-1)).toBe(6_000)
    await observer.refetch()
    await observer.refetch()
    expect(seen.at(-1)).toBe(24_000)
    unsubscribe()
    client.clear()
  })

  it("the ports poll returns to 10 s and resets once the port is up", () => {
    const b = newBackoff()
    expect(portsRefetchInterval(b, { dataUpdateCount: 1, errorUpdateCount: 0 }, true)).toBe(6_000)
    expect(portsRefetchInterval(b, { dataUpdateCount: 2, errorUpdateCount: 0 }, false)).toBe(10_000)
    expect(portsRefetchInterval(b, { dataUpdateCount: 3, errorUpdateCount: 0 }, true)).toBe(6_000)
  })

  it("the runner status backoff counts polls, not calls, and a busy phase resets it", () => {
    const b = newBackoff()
    const s = (phase: PreviewRunnerPhase, n: number) => ({ status: "success", data: data(phase), dataUpdateCount: n, errorUpdateCount: 0 })
    expect(runnerRefetchInterval(b, s("idle", 1))).toBe(8_000)
    for (let i = 0; i < 20; i++) expect(runnerRefetchInterval(b, s("idle", 1))).toBe(8_000)
    expect(runnerRefetchInterval(b, s("idle", 2))).toBe(16_000)
    expect(runnerRefetchInterval(b, s("idle", 3))).toBe(32_000)
    expect(runnerRefetchInterval(b, s("installing", 4))).toBe(1_000)
    expect(b.count).toBe(0)
  })
})
