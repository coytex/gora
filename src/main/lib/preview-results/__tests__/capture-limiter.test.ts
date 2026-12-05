import { describe, expect, it, vi } from "vitest"
import { CaptureCancelled, CaptureLimiter, CaptureRateLimited, CaptureTimedOut } from "../capture-limiter"

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

describe("capture limiter", () => {
  it("runs one capture at a time, in order", async () => {
    const limiter = new CaptureLimiter()
    let running = 0
    let peak = 0
    const order: number[] = []
    const task = (n: number) => async () => {
      running++
      peak = Math.max(peak, running)
      await sleep(15)
      order.push(n)
      running--
      return n
    }
    const results = await Promise.all([1, 2, 3].map((n) => limiter.run(task(n), { timeoutMs: 1_000 })))
    expect(results).toEqual([1, 2, 3])
    expect(order).toEqual([1, 2, 3])
    expect(peak).toBe(1)
    expect(limiter.busy).toBe(false)
  })

  it("lets a priority run (an agent waiting) go before the waiting ones, not before the running one", async () => {
    const limiter = new CaptureLimiter()
    const order: string[] = []
    const make = (name: string, ms = 10) => async () => {
      await sleep(ms)
      order.push(name)
    }
    const first = limiter.run(make("running", 30), { timeoutMs: 1_000 })
    const slow = limiter.run(make("waiting"), { timeoutMs: 1_000 })
    const agent = limiter.run(make("agent"), { timeoutMs: 1_000, priority: true })
    await Promise.all([first, slow, agent])
    expect(order).toEqual(["running", "agent", "waiting"])
  })

  it("stops a capture that outlasts its time limit, aborts its signal and frees the queue even if the task ignores it", async () => {
    const limiter = new CaptureLimiter()
    let signalled = false
    const stuck = limiter.run((signal) => { signal.addEventListener("abort", () => { signalled = true }); return new Promise<never>(() => undefined) }, { timeoutMs: 30 })
    const next = limiter.run(async () => "after", { timeoutMs: 1_000 })
    await expect(stuck).rejects.toBeInstanceOf(CaptureTimedOut)
    expect(signalled).toBe(true)
    expect(await next).toBe("after")
  })

  it("caps starts per window and says when to come back; the window then moves on", async () => {
    let now = 1_000_000
    const limiter = new CaptureLimiter(() => now)
    const cap = { key: "results", max: 2, windowMs: 600_000 }
    await limiter.run(async () => 1, { timeoutMs: 1_000, cap })
    now += 10_000
    await limiter.run(async () => 2, { timeoutMs: 1_000, cap })
    const refused = await limiter.run(async () => 3, { timeoutMs: 1_000, cap }).catch((error) => error)
    expect(refused).toBeInstanceOf(CaptureRateLimited)
    expect(refused.retryInMs).toBe(590_000)
    expect(limiter.check(cap)).toEqual({ ok: false, retryInMs: 590_000 })
    // another kind of work has its own budget
    expect(limiter.check({ key: "agent", max: 1, windowMs: 600_000 })).toEqual({ ok: true })
    now += 600_000
    expect(limiter.check(cap)).toEqual({ ok: true })
    expect(await limiter.run(async () => 4, { timeoutMs: 1_000, cap })).toBe(4)
  })

  it("a run that never starts within its queue wait gives up and leaves the queue", async () => {
    const limiter = new CaptureLimiter()
    const blocker = limiter.run(() => sleep(60), { timeoutMs: 1_000 })
    const impatient = limiter.run(async () => "late", { timeoutMs: 1_000, queueTimeoutMs: 10 })
    await expect(impatient).rejects.toBeInstanceOf(CaptureTimedOut)
    await blocker
    await vi.waitFor(() => expect(limiter.busy).toBe(false))
  })

  it("abortAll stops the running capture and drops the waiting ones (quit, switch off); later runs still work", async () => {
    const limiter = new CaptureLimiter()
    const running = limiter.run((signal) => new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(new Error("killed")))), { timeoutMs: 5_000 })
    const waiting = limiter.run(async () => "never", { timeoutMs: 1_000 })
    limiter.abortAll()
    await expect(running).rejects.toBeInstanceOf(CaptureCancelled)
    await expect(waiting).rejects.toBeInstanceOf(CaptureCancelled)
    expect(await limiter.run(async () => "fresh", { timeoutMs: 1_000 })).toBe("fresh")
  })
})
