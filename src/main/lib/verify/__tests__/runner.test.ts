import { describe, expect, it } from "vitest"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { runCheck, runChecks, type PlannedCheck } from "../runner"
import { fakeExec, makeEnv, makeRepo, put } from "./helpers"
import type { SlotDeps } from "../../server-resources/slots"

const def = (over: Record<string, unknown> = {}) => ({ inputs: ["src/**"], env: [], images: [], timeout: 60, deps: "none" as const, noCache: false, retry: true, needs: [], ...over })
const check = (id = "typecheck", over: Record<string, unknown> = {}): PlannedCheck => ({ id, command: `npm run ${id}`, def: def(over) as never, cwd: ".", adhoc: false })
const REPO = { "src/a.ts": "export const a = 1\n", "README.md": "x\n" }

describe("runner", () => {
  it("runs once, then serves the pass from the ledger without running again", async () => {
    const root = makeRepo(REPO)
    const x = fakeExec([{ output: "all good\n" }])
    const { env } = makeEnv(root, { exec: x.exec })
    const first = await runCheck(env, check())
    expect(first).toMatchObject({ decision: "ran", status: "pass" })
    const second = await runCheck(env, check())
    expect(second).toMatchObject({ decision: "cached", status: "pass", runId: first.runId })
    expect(x.calls).toHaveLength(1)
    expect(env.ledger.stats().hits).toBe(1)
    expect(env.ledger.stats().savedMs).toBe(first.durationMs)
    expect(readFileSync(first.evidence!, "utf8")).toContain("all good")
  })
  it("an edit to an input re-runs and says which file changed; an edit elsewhere is a hit", async () => {
    const root = makeRepo(REPO)
    const x = fakeExec()
    const { env } = makeEnv(root, { exec: x.exec })
    await runCheck(env, check())
    put(root, "README.md", "elsewhere\n")
    expect((await runCheck(env, check())).decision).toBe("cached")
    put(root, "src/a.ts", "export const a = 2\n")
    const explained = await runCheck(env, check(), { explainOnly: true })
    expect(explained).toMatchObject({ decision: "rerun", reasonCode: "inputs-changed", changedInputs: ["src/a.ts"] })
    expect(x.calls).toHaveLength(1)
    const again = await runCheck(env, check())
    expect(again.decision).toBe("ran")
    expect(x.calls).toHaveLength(2)
  })
  it("a failure is never a cache entry: it is re-run, and the same-inputs failure is explained", async () => {
    const root = makeRepo(REPO)
    const x = fakeExec([{ exit: 1, output: "boom\n" }, { exit: 1, output: "boom again\n" }, { exit: 0 }])
    const { env } = makeEnv(root, { exec: x.exec })
    const failed = await runCheck(env, check("t", { retry: true }))
    expect(failed.status).toBe("fail")
    expect(failed.tail).toContain("boom")
    expect(x.calls).toHaveLength(2) // one automatic retry
    const why = await runCheck(env, check("t"), { explainOnly: true })
    expect(why.reasonCode).toBe("last-failed")
    const fixed = await runCheck(env, check("t"))
    expect(fixed).toMatchObject({ decision: "ran", status: "pass" })
    expect(env.ledger.findPass(fixed.fingerprint)).not.toBeNull()
    expect(env.ledger.runs({ checkId: "t" }).filter((r) => r.status === "pass")).toHaveLength(1)
  })
  it("fail then pass on the retry is flaky: reported, not cached; two flakies switch the retry off", async () => {
    const root = makeRepo(REPO)
    const x = fakeExec([{ exit: 1 }, { exit: 0 }])
    const { env } = makeEnv(root, { exec: x.exec })
    const r = await runCheck(env, check("e2e"))
    expect(r).toMatchObject({ status: "flaky", flaky: true })
    expect(env.ledger.findPass(r.fingerprint)).toBeNull()
    expect((await runCheck(env, check("e2e"))).decision).toBe("ran")
    put(root, "src/a.ts", "1\n")
    x.script.push({ exit: 1 }, { exit: 0 })
    await runCheck(env, check("e2e"))
    expect(env.ledger.flakyCount("e2e")).toBeGreaterThanOrEqual(2)
    put(root, "src/a.ts", "2\n")
    x.calls.length = 0
    x.script.push({ exit: 1 })
    const noRetry = await runCheck(env, check("e2e"))
    expect(noRetry.status).toBe("fail")
    expect(x.calls).toHaveLength(1)
  })
  it("a timeout is recorded and not cached", async () => {
    const root = makeRepo(REPO)
    const { env } = makeEnv(root, { exec: fakeExec([{ exit: 143, timedOut: true }]).exec })
    const r = await runCheck(env, check())
    expect(r.status).toBe("timeout")
    expect(env.ledger.findPass(r.fingerprint)).toBeNull()
  })
  it("two identical concurrent runs start one command; the second waits and shares the result", async () => {
    const root = makeRepo(REPO)
    const x = fakeExec([{ delayMs: 80, output: "slow\n" }])
    const { env } = makeEnv(root, { exec: x.exec })
    const [a, b] = await Promise.all([runCheck(env, check()), runCheck(env, check())])
    expect(x.calls).toHaveLength(1)
    expect([a.decision, b.decision].sort()).toEqual(["deduped", "ran"])
    expect(a.runId).toBe(b.runId)
    expect(a.evidence).toBe(b.evidence)
    expect(env.ledger.hits().filter((h) => h.kind === "dedupe")).toHaveLength(1)
  })
  it("dedupes across callers that share a ledger but not memory (marker file)", async () => {
    const root = makeRepo(REPO)
    const x = fakeExec([{ delayMs: 120 }])
    const { env } = makeEnv(root, { exec: x.exec })
    const other = { ...env, exec: fakeExec().exec }
    const [a, b] = await Promise.all([runCheck(env, check()), (async () => { await new Promise((r) => setTimeout(r, 30)); return runCheck({ ...other, ledger: env.ledger }, check()) })()])
    expect(a.runId).toBe(b.runId)
  })
  it("a pass whose inputs changed while it ran is stale and not a cache entry", async () => {
    const root = makeRepo(REPO)
    const { env } = makeEnv(root, { exec: async () => { put(root, "src/a.ts", "edited during the run\n"); return { exit: 0, output: "ok", timedOut: false } } })
    const r = await runCheck(env, check())
    expect(r.status).toBe("pass")
    expect(env.ledger.findPass(r.fingerprint)).toBeNull()
    expect(env.ledger.lastRun("typecheck")?.stale).toBe(true)
  })
  it("noCache checks always run but are logged and deduped; force runs once", async () => {
    const root = makeRepo(REPO)
    const x = fakeExec()
    const { env } = makeEnv(root, { exec: x.exec })
    await runCheck(env, check("deploy", { noCache: true }))
    await runCheck(env, check("deploy", { noCache: true }))
    expect(x.calls).toHaveLength(2)
    await runCheck(env, check("tc"))
    await runCheck(env, check("tc"))
    expect(x.calls).toHaveLength(3)
    await runCheck(env, check("tc"), { force: true })
    expect(x.calls).toHaveLength(4)
  })
  it("an unknown docker image makes a check uncacheable", async () => {
    const root = makeRepo(REPO)
    const x = fakeExec()
    const { env } = makeEnv(root, { exec: x.exec, fp: { ...(makeEnv(root).env.fp), dockerImageId: () => null } })
    await runCheck(env, check("db", { images: ["postgres:16"] }))
    const again = await runCheck(env, check("db", { images: ["postgres:16"] }))
    expect(again.reasonCode).toBe("uncacheable")
    expect(x.calls).toHaveLength(2)
  })
  it("invalidate forgets passes of a check; a toolchain change is a miss", async () => {
    const root = makeRepo(REPO)
    const x = fakeExec()
    let node = "v22"
    const base = makeEnv(root).env.fp
    const { env } = makeEnv(root, { exec: x.exec, fp: { ...base, probe: () => node } })
    await runCheck(env, check("a", { inputs: ["src/**"] }), {})
    const planned = { ...check("a"), command: "node x.js" }
    await runCheck(env, planned)
    expect((await runCheck(env, planned)).decision).toBe("cached")
    env.ledger.invalidate(["a"], Date.now() + 5)
    expect((await runCheck(env, planned)).decision).toBe("ran")
    node = "v24"
    const { resetFingerprintCaches } = await import("../fingerprint")
    resetFingerprintCaches()
    const after = await runCheck(env, planned, { explainOnly: true })
    expect(after.reasonCode).toBe("toolchain")
  })
  it("needs: a check whose need failed is skipped", async () => {
    const root = makeRepo(REPO)
    const x = fakeExec([{ exit: 1 }, { exit: 1 }])
    const { env } = makeEnv(root, { exec: x.exec })
    const results = await runChecks(env, [check("e2e", { needs: ["typecheck"] }), check("typecheck")])
    expect(results.find((r) => r.id === "e2e")).toMatchObject({ decision: "skip", status: "skipped", reasonCode: "needs-failed" })
    expect(x.calls).toHaveLength(2)
  })
  it("heavy checks wait for a slot and release it", async () => {
    const root = makeRepo(REPO)
    const slots: SlotDeps = {
      dir: mkdtempSync(join(tmpdir(), "slots-")), now: Date.now, alive: () => true,
      resources: () => ({ memory: { totalMb: 100_000, availableMb: 80_000, usedMb: 1, limitMb: 100_000, oomKills: 0 }, cpu: { cores: 32, load1: 1 } }),
      limits: () => ({ maxSlots: 1, reserveMb: 1000, loadFactor: 1.5 }),
    }
    const x = fakeExec([{ delayMs: 60 }, { delayMs: 10 }])
    const { env } = makeEnv(root, { exec: x.exec, slots })
    const heavy = (id: string) => check(id, { heavy: { mem: "2g" } })
    const results = await Promise.all([runCheck(env, heavy("a")), runCheck(env, heavy("b"))])
    expect(results.map((r) => r.status)).toEqual(["pass", "pass"])
    expect(Math.max(...results.map((r) => r.queuedMs))).toBeGreaterThan(0)
    const { snapshot } = await import("../../server-resources/slots")
    expect(snapshot(slots).held).toHaveLength(0)
  })
  it("env values and tokens never reach the log or the ledger", async () => {
    const root = makeRepo(REPO)
    const { env } = makeEnv(root, { exec: fakeExec([{ output: "connecting with hunter2hunter2 and Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123\n" }]).exec, secretValues: ["hunter2hunter2"] })
    const planned: PlannedCheck = { ...check(), command: "PGPASSWORD=pw1234567 npm test", extraEnv: { PGPASSWORD: "pw1234567" } }
    const r = await runCheck(env, planned)
    const log = readFileSync(r.evidence!, "utf8")
    expect(log).not.toContain("hunter2hunter2")
    expect(log).not.toContain("abcdefghijklmnopqrstuvwxyz0123")
    expect(log).not.toContain("pw1234567")
    expect(readFileSync(join(env.ledger.dir, "ledger.jsonl"), "utf8")).not.toContain("pw1234567")
  })
})
