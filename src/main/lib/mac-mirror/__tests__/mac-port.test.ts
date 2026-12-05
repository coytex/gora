import { describe, expect, it, vi } from "vitest"
import { MacOutdated, MacRefusal, MacWaiting } from "../apply"
import { createExecutorMacPort, findMirrorGrant, MIRROR_TASK_PREFIX } from "../mac-port"

type Result = { outcome: string; code?: string; data?: unknown }
const ROOT = "/Users/o/App"

function grant(overrides: Record<string, unknown> = {}) {
  return {
    state: "active",
    grant: {
      grantId: "grant-1", deviceId: "mac-1", scopes: ["files.rw"], fileRoots: [{ path: "/Users/o", mode: "rw" }],
      approvalKind: "standing", endsWithTask: false, taskId: "task-1", lineageRoot: ["run-1"], ...overrides,
    },
  }
}

function fake(options: { grants?: unknown[]; connected?: boolean; stop?: boolean; answer?: (op: string, args: any) => Result } = {}) {
  const calls: Array<{ op: string; args: any; scope: string; grantId: string }> = []
  const runCommand = vi.fn(async (input: any) => {
    calls.push({ op: input.op, args: input.args, scope: input.scope, grantId: input.grantId })
    return (options.answer?.(input.op, input.args) ?? { outcome: "success", data: {} }) as any
  })
  const endpoint = {
    ledger: { listGrants: () => options.grants ?? [grant()] },
    listDevices: () => [{ deviceId: "mac-1", apiDeviceId: "api-1", connected: options.connected ?? true }],
    clientFor: () => ({ runCommand }),
    stopPending: () => options.stop === true,
  } as any
  return { calls, port: createExecutorMacPort({ endpoint, deviceId: "mac-1", macRoot: ROOT }), endpoint }
}

describe("the executor port", () => {
  it("uses only a standing grant, or the one this feature asked for, that covers the folder with rw", () => {
    const ep = (grants: unknown[]) => ({ ledger: { listGrants: () => grants } }) as any
    expect(findMirrorGrant(ep([grant()]), "mac-1", ROOT)).toBeTruthy()
    expect(findMirrorGrant(ep([grant({ approvalKind: "task", endsWithTask: true, taskId: `${MIRROR_TASK_PREFIX}p1` })]), "mac-1", ROOT)).toBeTruthy()
    // someone else's per-task grant, another device, read-only, another folder, another scope, ended
    expect(findMirrorGrant(ep([grant({ approvalKind: "task", endsWithTask: true })]), "mac-1", ROOT)).toBeUndefined()
    expect(findMirrorGrant(ep([grant()]), "mac-2", ROOT)).toBeUndefined()
    expect(findMirrorGrant(ep([grant({ fileRoots: [{ path: "/Users/o", mode: "ro" }] })]), "mac-1", ROOT)).toBeUndefined()
    expect(findMirrorGrant(ep([grant({ fileRoots: [{ path: "/Users/o/Other", mode: "rw" }] })]), "mac-1", ROOT)).toBeUndefined()
    expect(findMirrorGrant(ep([grant({ scopes: ["terminal"] })]), "mac-1", ROOT)).toBeUndefined()
    expect(findMirrorGrant(ep([{ ...grant(), state: "ended" }]), "mac-1", ROOT)).toBeUndefined()
  })

  it("waits (never fails a file) when the Mac is offline, stopped or has no access", async () => {
    await expect(fake({ connected: false }).port.ready()).rejects.toMatchObject({ reason: "offline" })
    await expect(fake({ stop: true }).port.ready()).rejects.toMatchObject({ reason: "stopped" })
    await expect(fake({ grants: [] }).port.ready()).rejects.toMatchObject({ reason: "no-access" })
    await expect(fake({ grants: [] }).port.ready()).rejects.toBeInstanceOf(MacWaiting)
  })

  it("sends typed files.* commands with absolute paths, base64url content, ifMatchSha256 and atomic", async () => {
    const { port, calls } = fake({ answer: (op) => (op === "files.stat" ? { outcome: "success", data: { type: "file", size: 3 } } : op === "files.read" ? { outcome: "success", data: { content: Buffer.from("abc").toString("base64url") } } : { outcome: "success", data: {} }) })
    expect((await port.read(`${ROOT}/a.md`))?.toString()).toBe("abc")
    await port.write(`${ROOT}/a.md`, Buffer.from("xyz"), { ifMatchSha256: "ab".repeat(32), atomic: true })
    await port.mkdir(`${ROOT}/d`)
    await port.trash(`${ROOT}/a.md`)
    expect(calls.map((c) => c.op)).toEqual(["files.stat", "files.read", "files.write", "files.mkdir", "files.trash"])
    expect(calls[1]!.args).toEqual({ path: `${ROOT}/a.md`, offset: 0, length: 3, noSymlinks: true, confineTo: ROOT })
    expect(calls[2]!.args).toEqual({ path: `${ROOT}/a.md`, content: Buffer.from("xyz").toString("base64url"), atomic: true, ifMatchSha256: "ab".repeat(32), noSymlinks: true, confineTo: ROOT })
    expect(calls.every((c) => c.scope === "files.rw" && c.grantId === "grant-1")).toBe(true)
  })

  it("maps answers: NOT_FOUND is nothing there, CONFLICT and limits are the file's, an unknown outcome waits", async () => {
    const answers: Record<string, Result> = {}
    const { port } = fake({ answer: (op) => answers[op] ?? { outcome: "success", data: {} } })
    answers["files.stat"] = { outcome: "error", code: "NOT_FOUND" }
    expect(await port.stat(`${ROOT}/x`)).toBeNull()
    expect(await port.read(`${ROOT}/x`)).toBeNull()
    answers["files.write"] = { outcome: "error", data: { code: "CONFLICT" } }
    await expect(port.write(`${ROOT}/x`, Buffer.from("a"), { atomic: true })).rejects.toMatchObject({ code: "CONFLICT" })
    answers["files.write"] = { outcome: "UNKNOWN_OUTCOME", code: "CANCEL_REQUESTED" }
    await expect(port.write(`${ROOT}/x`, Buffer.from("a"), { atomic: true })).rejects.toBeInstanceOf(MacWaiting)
    answers["files.write"] = { outcome: "rejected", code: "GRANT_REVOKED" }
    await expect(port.write(`${ROOT}/x`, Buffer.from("a"), { atomic: true })).rejects.toMatchObject({ reason: "stopped" })
    answers["files.stat"] = { outcome: "success", data: { type: "file", size: 9 * 1024 * 1024 } }
    await expect(port.read(`${ROOT}/big`)).rejects.toBeInstanceOf(MacRefusal)
  })

  it("asks for modes and hash-guarded trash in the command itself; there is no chmod and no terminal", async () => {
    const { port, calls } = fake()
    await port.write(`${ROOT}/run.sh`, Buffer.from("x"), { atomic: true, createOnly: true, mode: 0o755 })
    await port.trash(`${ROOT}/a.md`, { ifMatchSha256: "cd".repeat(32) })
    expect(calls[0]!.args).toMatchObject({ atomic: true, createOnly: true, mode: 0o755 })
    expect(calls[1]).toMatchObject({ op: "files.trash", args: { path: `${ROOT}/a.md`, ifMatchSha256: "cd".repeat(32) } })
    expect((port as any).chmod).toBeUndefined()
    expect(calls.every((c) => c.scope === "files.rw")).toBe(true)
  })

  it("probes once that the Mac app guards writes itself: a current app says «not found», an older one rejects the arguments and nothing is written", async () => {
    const current = fake({ answer: (op) => (op === "files.trash" ? { outcome: "error", code: "NOT_FOUND" } : { outcome: "success", data: {} }) })
    await current.port.ready()
    await current.port.ready()
    expect(current.calls.filter((c) => c.op === "files.trash")).toHaveLength(1) // once per port
    expect(current.calls[0]!.args.ifMatchSha256).toMatch(/^0{64}$/)
    expect(current.calls[0]!.args).toMatchObject({ noSymlinks: true, confineTo: ROOT })
    expect(current.calls[0]!.args.path).toMatch(new RegExp(`^${ROOT}/\\.gora-probe-`))
    const old = fake({ answer: (op) => (op === "files.trash" ? { outcome: "rejected", code: "SCOPE_DENIED" } : { outcome: "success", data: {} }) })
    await expect(old.port.ready()).rejects.toBeInstanceOf(MacOutdated)
    expect(old.calls.map((c) => c.op)).toEqual(["files.trash"])
  })

  it("every Mac call (stat, read, write, mkdir, trash, the probe) carries noSymlinks and confineTo = the mirrored folder", async () => {
    const { port, calls } = fake({ answer: (op, args) => (op === "files.stat" ? { outcome: "success", data: { type: "file", size: 1 } } : op === "files.read" ? { outcome: "success", data: { content: "YQ" } } : op === "files.trash" && String(args.path).includes(".gora-probe") ? { outcome: "error", code: "NOT_FOUND" } : { outcome: "success", data: {} }) })
    await port.ready()
    await port.read(`${ROOT}/a`)
    await port.write(`${ROOT}/a`, Buffer.from("x"), { atomic: true, createOnly: true })
    await port.mkdir(`${ROOT}/d`)
    await port.trash(`${ROOT}/a`, { ifMatchSha256: "cd".repeat(32) })
    expect(calls.map((c) => c.op)).toEqual(["files.trash", "files.stat", "files.read", "files.write", "files.mkdir", "files.trash"])
    for (const call of calls) expect(call.args, call.op).toMatchObject({ noSymlinks: true, confineTo: ROOT })
  })

  it("a Mac app that does not know noSymlinks/confineTo (it rejects the arguments) is outdated: nothing is written", async () => {
    const old = fake({ answer: (op, args) => (op === "files.trash" && "noSymlinks" in args ? { outcome: "rejected", code: "SCOPE_DENIED" } : { outcome: "success", data: {} }) })
    await expect(old.port.ready()).rejects.toBeInstanceOf(MacOutdated)
    expect(old.calls.map((c) => c.op)).toEqual(["files.trash"])
  })

  it("marks a wait as «before send» only when the command never left the server", async () => {
    await expect(fake({ connected: false }).port.ready()).rejects.toMatchObject({ beforeSend: true })
    await expect(fake({ grants: [] }).port.ready()).rejects.toMatchObject({ beforeSend: true })
    const rejected = fake({ answer: () => ({ outcome: "rejected", code: "GRANT_EXPIRED" }) })
    await expect(rejected.port.mkdir(`${ROOT}/d`)).rejects.toMatchObject({ beforeSend: true })
    const lost = fake({ answer: () => ({ outcome: "UNKNOWN_OUTCOME", code: "CANCEL_REQUESTED" }) })
    await expect(lost.port.write(`${ROOT}/x`, Buffer.from("a"), { atomic: true })).rejects.toMatchObject({ beforeSend: false })
    const cutLink = fake()
    ;(cutLink.endpoint as any).clientFor = () => ({ runCommand: () => { throw new Error("no link") } })
    await expect(cutLink.port.mkdir(`${ROOT}/d`)).rejects.toMatchObject({ beforeSend: true })
    const dropped = fake()
    ;(dropped.endpoint as any).clientFor = () => ({ runCommand: async () => { throw new Error("socket closed") } })
    await expect(dropped.port.mkdir(`${ROOT}/d`)).rejects.toMatchObject({ beforeSend: false })
  })

  it("takes the narrowest grant that covers the folder, not the widest", () => {
    const ep = (grants: unknown[]) => ({ ledger: { listGrants: () => grants } }) as any
    const wide = grant({ grantId: "wide", fileRoots: [{ path: "/Users/o", mode: "rw" }] })
    const narrow = grant({ grantId: "narrow", approvalKind: "task", endsWithTask: true, taskId: `${MIRROR_TASK_PREFIX}p1`, fileRoots: [{ path: ROOT, mode: "rw" }] })
    expect(findMirrorGrant(ep([wide, narrow]), "mac-1", ROOT)?.grant.grantId).toBe("narrow")
    expect(findMirrorGrant(ep([narrow, wide]), "mac-1", ROOT)?.grant.grantId).toBe("narrow")
  })
})
