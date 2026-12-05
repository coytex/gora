import { afterEach, describe, expect, it, vi } from "vitest"
import type { ResultJob } from "../../../../shared/preview-results"
import type { BrowserInstall } from "../../chat-files/screenshot-tool"
import { CaptureLimiter } from "../capture-limiter"
import { captureResultJob, createResultWorker, holdSite, pidsTight, resetServerCaptureForTests, serverAgentSnap, serverBrowser, serverCaptureAvailable, type JobDeps, type SiteDeps } from "../server-capture"

const browser: BrowserInstall = { executable: "/x/chrome-headless-shell", headlessShell: true, libraryPaths: [] }
const job: ResultJob = { chatId: "c1", projectId: "p1", fingerprint: "f1", mainHead: "h1", cardId: null }

function sites(over: Partial<SiteDeps> = {}): SiteDeps & { released: string[]; started: string[] } {
  let clock = 0
  const released: string[] = []
  const started: string[] = []
  return {
    released,
    started,
    status: async (key) => ({ phase: "running", url: `http://localhost:${key === "main" ? 3000 : 3001}/some/path?x=1`, trusted: true }),
    start: async (key) => { started.push(key) },
    release: (key) => { released.push(key) },
    keyFor: (_chat, main) => (main ? "main" : "chat:c1"),
    sleep: async (ms) => { clock += ms },
    now: () => clock,
    ...over,
  }
}

afterEach(() => resetServerCaptureForTests())

describe("holdSite", () => {
  it("returns the site's own front page address and releases the viewer when asked", async () => {
    const deps = sites()
    const hold = await holdSite("c1", false, 10_000, deps)
    expect(hold?.url).toBe("http://localhost:3001/")
    expect(deps.released).toEqual([])
    hold!.release()
    expect(deps.released).toEqual(["chat:c1"])
  })

  it("starts a stopped, trusted site and waits for it", async () => {
    let phase = "stopped"
    const deps = sites({ status: async () => ({ phase, url: phase === "running" ? "http://localhost:3001/" : null, trusted: true }), start: async () => { phase = "running" } })
    expect((await holdSite("c1", false, 10_000, deps))?.url).toBe("http://localhost:3001/")
  })

  it("never starts the code of a project that was not trusted, and lets the viewer go", async () => {
    const deps = sites({ status: async () => ({ phase: "idle", url: null, trusted: false }) })
    expect(await holdSite("c1", false, 10_000, deps)).toBeNull()
    expect(deps.started).toEqual([])
    expect(deps.released).toEqual(["chat:c1"])
  })

  it("gives up when the site fails, or does not come up in time", async () => {
    expect(await holdSite("c1", false, 10_000, sites({ status: async () => ({ phase: "failed", url: null, trusted: true }) }))).toBeNull()
    expect(await holdSite("c1", false, 4_000, sites({ status: async () => ({ phase: "starting", url: null, trusted: true }) }))).toBeNull()
  })
})

describe("captureResultJob", () => {
  const pairResult = { shots: { "before-desktop": "AAAA", "after-desktop": "BBBB", "before-phone": "CCCC", "after-phone": "DDDD" }, regions: { desktop: { before: [], after: [], beforeSize: { w: 1, h: 1 }, afterSize: { w: 1, h: 1 } } } }
  const make = (over: Partial<JobDeps> = {}) => {
    const deps = sites()
    const saved: unknown[] = []
    const jobDeps: JobDeps = {
      browser: async () => browser,
      sites: deps,
      save: (async (input: unknown) => { saved.push(input); return { ok: true, cardId: "card" } }) as JobDeps["save"],
      limiter: new CaptureLimiter(),
      pair: async () => pairResult as never,
      pidsTight: () => false,
      ...over,
    }
    return { jobDeps, saved, deps }
  }

  it("takes both sites' pictures and saves them in the format the desktop used (base64 PNG per before|after-size, regions)", async () => {
    const urls: Array<{ before: string; after: string }> = []
    const { jobDeps, saved, deps } = make({ pair: async (u) => { urls.push(u); return pairResult as never } })
    expect(await captureResultJob(job, jobDeps)).toBe("ok")
    expect(urls).toEqual([{ before: "http://localhost:3000/", after: "http://localhost:3001/" }])
    const input = saved[0] as { shots: Record<string, Buffer>; regions: unknown; failed: boolean; chatId: string; fingerprint: string }
    expect(input).toMatchObject({ chatId: "c1", fingerprint: "f1", failed: false })
    expect(Object.keys(input.shots).sort()).toEqual(["after-desktop", "after-phone", "before-desktop", "before-phone"])
    expect(Buffer.isBuffer(input.shots["after-desktop"])).toBe(true)
    expect(input.regions).toEqual(pairResult.regions)
    // both sites were held for the pictures and let go after
    expect(deps.released.sort()).toEqual(["chat:c1", "main"])
  })

  it("is deferred, no site started, when the container is near its pid limit", async () => {
    const tight = make({ pidsTight: () => true })
    expect(await captureResultJob(job, tight.jobDeps)).toBe("deferred")
    expect(tight.deps.released).toEqual([])
    expect(pidsTight(0.84)).toBe(false)
    expect(pidsTight(0.9)).toBe(true)
    expect(pidsTight(null)).toBe(false)
  })

  it("is deferred, nothing tried, when the server has no working browser or the budget is full", async () => {
    const none = make({ browser: async () => null })
    expect(await captureResultJob(job, none.jobDeps)).toBe("deferred")
    expect(none.deps.released).toEqual([])
    const limiter = new CaptureLimiter()
    for (let i = 0; i < 12; i++) await limiter.run(async () => 1, { timeoutMs: 1_000, cap: { key: "results", max: 12, windowMs: 600_000 } })
    expect(await captureResultJob(job, make({ limiter }).jobDeps)).toBe("deferred")
  })

  it("a site that does not come up, or a browser that fails, is «failed» (and lets the sites go)", async () => {
    const down = make()
    down.jobDeps.sites = sites({ status: async () => ({ phase: "failed", url: null, trusted: true }) })
    expect(await captureResultJob(job, down.jobDeps)).toBe("failed")
    const broken = make({ pair: async () => { throw new Error("load timeout") } })
    expect(await captureResultJob(job, broken.jobDeps)).toBe("failed")
    expect(broken.deps.released.sort()).toEqual(["chat:c1", "main"])
    expect(broken.saved).toEqual([])
  })

  it("a cancelled capture (quit, switch off) is «cancelled», not a failure", async () => {
    const limiter = new CaptureLimiter()
    const { jobDeps } = make({ limiter, pair: (_u, _b, signal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("capture cancelled")))) })
    const running = captureResultJob(job, jobDeps)
    await vi.waitFor(() => expect(limiter.busy).toBe(true))
    limiter.abortAll()
    expect(await running).toBe("cancelled")
  })

  it("a stale save (the chat moved on) counts as done", async () => {
    const { jobDeps } = make({ save: (async () => ({ ok: false, reason: "stale" })) as JobDeps["save"] })
    expect(await captureResultJob(job, jobDeps)).toBe("ok")
  })
})

describe("result worker", () => {
  const make = (over: Record<string, unknown> = {}) => {
    let now = 5_000_000
    const captured: string[] = []
    const failed: string[] = []
    const deps = {
      jobs: async () => [job, { ...job, chatId: "c2" }],
      capture: async (item: ResultJob) => { captured.push(item.chatId); return "ok" as const },
      markFailed: async (item: ResultJob) => { failed.push(item.chatId) },
      enabled: () => true,
      browser: async () => browser,
      limiter: new CaptureLimiter(() => now),
      pidsTight: () => false,
      now: () => now,
      ...over,
    }
    return { worker: createResultWorker(deps as never), captured, failed, tick: (ms: number) => { now += ms } }
  }

  it("takes one job per pass (serialised), and skips what it just saved", async () => {
    const { worker, captured, tick } = make()
    expect((await worker.pass()).took?.chatId).toBe("c1")
    expect((await worker.pass()).took?.chatId).toBe("c2")
    expect((await worker.pass()).took).toBeNull()
    expect(captured).toEqual(["c1", "c2"])
    tick(31_000)
    expect((await worker.pass()).took?.chatId).toBe("c1")
  })

  it("does nothing with the switch off or without a browser", async () => {
    const off = make({ enabled: () => false })
    expect(await off.worker.pass()).toEqual({ took: null, outcome: "off" })
    const none = make({ browser: async () => null })
    expect(await none.worker.pass()).toEqual({ took: null, outcome: "deferred" })
    expect(off.captured.concat(none.captured)).toEqual([])
  })

  it("marks a card «could not be taken» only after two failures, and then stops asking", async () => {
    const { worker, failed } = make({ jobs: async () => [job], capture: async () => "failed" as const })
    await worker.pass()
    expect(failed).toEqual([])
    await worker.pass()
    expect(failed).toEqual(["c1"])
    expect((await worker.pass()).took).toBeNull()
  })

  it("a deferred or cancelled job is not counted as an attempt", async () => {
    for (const outcome of ["deferred", "cancelled"] as const) {
      const { worker, failed } = make({ jobs: async () => [job], capture: async () => outcome })
      for (let i = 0; i < 4; i++) await worker.pass()
      expect(failed).toEqual([])
    }
  })

  it("does not start while the limiter is busy with another capture", async () => {
    const limiter = new CaptureLimiter()
    const running = limiter.run(() => new Promise((resolve) => setTimeout(resolve, 30)), { timeoutMs: 1_000 })
    const { worker, captured } = make({ limiter })
    expect((await worker.pass()).outcome).toBe("busy")
    await running
    expect(captured).toEqual([])
  })
})

describe("the browser probe and the desktop's fallback signal", () => {
  it("a Chromium that does not start (missing libraries) is no browser; a working one is cached", async () => {
    const starts = vi.fn(async () => false)
    resetServerCaptureForTests({ probe: { find: () => browser, starts } })
    expect(await serverBrowser()).toBeNull()
    expect(await serverBrowser()).toBeNull()
    expect(starts).toHaveBeenCalledTimes(1)
    const works = vi.fn(async () => true)
    resetServerCaptureForTests({ probe: { find: () => browser, starts: works } })
    expect(await serverBrowser()).toBe(browser)
    expect(await serverBrowser()).toBe(browser)
    expect(works).toHaveBeenCalledTimes(1)
  })

  it("no Chromium at all is null, and the desktop is told «the server cannot» (worker not running counts too)", async () => {
    resetServerCaptureForTests({ probe: { find: () => null, starts: async () => true } })
    expect(await serverBrowser()).toBeNull()
    expect(await serverCaptureAvailable()).toBe(false)
    resetServerCaptureForTests({ probe: { find: () => browser, starts: async () => true } })
    // a working browser but no capture worker (a desktop's own main process): still «the server cannot»
    expect(await serverCaptureAvailable()).toBe(false)
  })
})

describe("serverAgentSnap", () => {
  const png = Buffer.from("png")
  const deps = (over: Partial<JobDeps> = {}): JobDeps & { agentSiteWaitMs?: number } => ({ browser: async () => browser, sites: sites(), save: (async () => ({ ok: true, cardId: "x" })) as JobDeps["save"], limiter: new CaptureLimiter(), pidsTight: () => false, agentSiteWaitMs: 3_000, ...over })

  it("answers a plain failure, not a start, when the container is near its pid limit", async () => {
    expect(await serverAgentSnap({ chatId: "c1", path: "/", url: null, width: 390 }, deps({ pidsTight: () => true }))).toMatchObject({ ok: false, code: "failed" })
  })

  it("answers null (the owner's window then tries) when the server has no browser", async () => {
    expect(await serverAgentSnap({ chatId: "c1", path: "/", url: null, width: 390 }, deps({ browser: async () => null }))).toBeNull()
  })

  it("says «starting» when the chat's site is not up yet, and refuses a non-local address", async () => {
    const starting = deps({ sites: sites({ status: async () => ({ phase: "starting", url: null, trusted: true }) }) })
    expect(await serverAgentSnap({ chatId: "c1", path: "/", url: null, width: 390 }, starting)).toEqual({ ok: false, code: "starting" })
    expect(await serverAgentSnap({ chatId: "c1", path: "/", url: "http://169.254.169.254/latest", width: 390 }, deps())).toMatchObject({ ok: false, code: "failed" })
    expect(await serverAgentSnap({ chatId: "c1", path: "/", url: "https://example.com/", width: 390 }, deps())).toMatchObject({ ok: false, code: "failed" })
  })

  it("is rate limited per window with a clear message", async () => {
    const limiter = new CaptureLimiter()
    for (let i = 0; i < 60; i++) await limiter.run(async () => 1, { timeoutMs: 1_000, cap: { key: "agent", max: 60, windowMs: 600_000 } })
    const outcome = await serverAgentSnap({ chatId: "c1", path: "/", url: "http://localhost:3001/", width: 390 }, deps({ limiter }))
    expect(outcome).toMatchObject({ ok: false, code: "failed" })
    expect((outcome as { message?: string }).message).toMatch(/too many screenshots/)
    void png
  })
})
