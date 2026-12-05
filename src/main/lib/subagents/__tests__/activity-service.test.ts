import { describe, expect, it } from "vitest"
import { createSubagentActivityRegistry } from "../activity-registry"
import { createSubagentActivityService } from "../activity-service"

describe("subagent activity service", () => {
  it("reports an aborted child as stopped, never succeeded", async () => {
    const registry = createSubagentActivityRegistry()
    const service = createSubagentActivityService(registry)
    const promise = service.run(
      {
        runId: "abort-me",
        provider: "cursor",
        prompt: "wait",
        cwd: "/repo",
        mode: "agent",
      },
      async ({ signal }) =>
        new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true }),
        ),
    )
    service.cancel("abort-me", "user")
    await promise
    expect(registry.get("abort-me")?.status).toBe("stopped")
    registry.dispose()
  })

  it("reports a runner that rejects on abort as stopped", async () => {
    const registry = createSubagentActivityRegistry()
    const service = createSubagentActivityService(registry)
    const promise = service.run(
      {
        runId: "reject-on-abort",
        provider: "cursor",
        prompt: "wait",
        cwd: "/repo",
        mode: "agent",
      },
      async ({ signal }) =>
        new Promise<void>((_resolve, reject) =>
          signal.addEventListener(
            "abort",
            () => reject(new Error("provider aborted")),
            { once: true },
          ),
        ),
    )

    service.cancel("reject-on-abort", "user")
    await promise

    expect(registry.get("reject-on-abort")?.status).toBe("stopped")
    registry.dispose()
  })

  it("prevents an old same-id attempt from emitting or settling its replacement", async () => {
    const registry = createSubagentActivityRegistry()
    const service = createSubagentActivityService(registry)
    let oldEmit: ((chunk: { type: "text-delta"; text: string }) => void) | undefined
    let settleOld: (() => void) | undefined
    let settleReplacement: (() => void) | undefined

    const oldRun = service.run(
      {
        runId: "same-id",
        provider: "cursor",
        prompt: "old",
        cwd: "/repo",
        mode: "agent",
      },
      async ({ emit }) => {
        oldEmit = emit
        await new Promise<void>((resolve) => {
          settleOld = resolve
        })
      },
    )
    const replacementRun = service.run(
      {
        runId: "same-id",
        provider: "cursor",
        prompt: "replacement",
        cwd: "/repo",
        mode: "agent",
      },
      async () =>
        new Promise<void>((resolve) => {
          settleReplacement = resolve
        }),
    )

    oldEmit?.({ type: "text-delta", text: "stale" })
    settleOld?.()
    await oldRun

    expect(registry.get("same-id")?.status).toBe("running")
    expect(registry.get("same-id")?.events).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "text-delta", text: "stale" }),
      ]),
    )

    service.cancel("same-id", "user")
    settleReplacement?.()
    await replacementRun
    registry.dispose()
  })

  it("prevents an old same-id failure from failing its replacement", async () => {
    const registry = createSubagentActivityRegistry()
    const service = createSubagentActivityService(registry)
    let rejectOld: ((error: Error) => void) | undefined
    let settleReplacement: (() => void) | undefined

    const oldRun = service.run(
      {
        runId: "same-failing-id",
        provider: "cursor",
        prompt: "old",
        cwd: "/repo",
        mode: "agent",
      },
      async () =>
        new Promise<void>((_resolve, reject) => {
          rejectOld = reject
        }),
    )
    const replacementRun = service.run(
      {
        runId: "same-failing-id",
        provider: "cursor",
        prompt: "replacement",
        cwd: "/repo",
        mode: "agent",
      },
      async () =>
        new Promise<void>((resolve) => {
          settleReplacement = resolve
        }),
    )

    rejectOld?.(new Error("stale failure"))
    await oldRun
    expect(registry.get("same-failing-id")?.status).toBe("running")

    service.cancel("same-failing-id", "user")
    settleReplacement?.()
    await replacementRun
    registry.dispose()
  })

  it("does not let first-attempt cleanup cancel the replacement owner", async () => {
    const registry = createSubagentActivityRegistry()
    const service = createSubagentActivityService(registry)
    let firstController: AbortController | undefined
    let settleFirst: (() => void) | undefined
    let settleReplacement: (() => void) | undefined

    const firstRun = service.run(
      {
        runId: "cleanup-race",
        provider: "cursor",
        prompt: "first",
        cwd: "/repo",
        mode: "agent",
      },
      async ({ controller }) => {
        firstController = controller
        await new Promise<void>((resolve) => {
          settleFirst = resolve
        })
      },
    )
    const replacementRun = service.run(
      {
        runId: "cleanup-race",
        provider: "cursor",
        prompt: "replacement",
        cwd: "/repo",
        mode: "agent",
      },
      async () =>
        new Promise<void>((resolve) => {
          settleReplacement = resolve
        }),
    )

    expect(
      service.cancelOwned("cleanup-race", firstController!, "user"),
    ).toBe(false)
    expect(registry.get("cleanup-race")?.status).toBe("running")

    settleFirst?.()
    await firstRun
    service.cancel("cleanup-race", "user")
    settleReplacement?.()
    await replacementRun
    registry.dispose()
  })

  it("rejects restart while the source run is non-terminal", async () => {
    const registry = createSubagentActivityRegistry()
    const service = createSubagentActivityService(registry)
    const run = service.run(
      {
        runId: "still-running",
        provider: "cursor",
        prompt: "wait",
        cwd: "/repo",
        mode: "agent",
      },
      async ({ signal }) =>
        new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true }),
        ),
    )

    await expect(
      service.restartRun("still-running", async () => {}),
    ).rejects.toThrow("Cannot restart non-terminal subagent run: still-running")

    service.cancel("still-running", "user")
    await run
    registry.dispose()
  })

  it("cancels only runs in the requested plan scope", async () => {
    const registry = createSubagentActivityRegistry()
    const service = createSubagentActivityService(registry)
    const runner = async ({ signal }: { signal: AbortSignal }) =>
      new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      )
    const runA1 = service.run(
      {
        runId: "a-1",
        planId: "plan-A",
        provider: "cursor",
        prompt: "one",
        cwd: "/repo",
        mode: "agent",
      },
      runner,
    )
    const runA2 = service.run(
      {
        runId: "a-2",
        planId: "plan-A",
        provider: "cursor",
        prompt: "two",
        cwd: "/repo",
        mode: "agent",
      },
      runner,
    )
    const runB = service.run(
      {
        runId: "b-1",
        planId: "plan-B",
        provider: "cursor",
        prompt: "three",
        cwd: "/repo",
        mode: "agent",
      },
      runner,
    )

    expect(service.cancelScope({ planId: "plan-A" }, "plan")).toEqual([
      "a-1",
      "a-2",
    ])
    await Promise.all([runA1, runA2])
    expect(registry.get("a-1")?.status).toBe("stopped")
    expect(registry.get("a-2")?.status).toBe("stopped")
    expect(registry.get("b-1")?.status).toBe("running")

    service.cancel("b-1", "user")
    await runB
    registry.dispose()
  })
})
