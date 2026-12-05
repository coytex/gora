import { describe, expect, it } from "vitest"
import { applyHeadline, conflictLine, mirrorRequestIdOf, refusedKey, requestPhase, waitingAction } from "../mac-mirror-lib"

describe("the apply card's headline", () => {
  const base = { done: 0, conflicts: [], waitReason: null, message: null }
  it("says applied with the count, applied with nothing, applying, undone", () => {
    expect(applyHeadline({ ...base, state: "applied", done: 3 })).toEqual({ key: "chat.macMirror.apply.applied", params: { done: 3 }, tone: "normal" })
    expect(applyHeadline({ ...base, state: "applied" }).key).toBe("chat.macMirror.apply.appliedNone")
    expect(applyHeadline({ ...base, state: "applying" }).key).toBe("chat.macMirror.apply.applying")
    expect(applyHeadline({ ...base, state: "undone" }).key).toBe("chat.macMirror.apply.undone")
  })
  it("a Mac that could not write some files says so (not «not written»), and the new refusal reasons have words", () => {
    expect(applyHeadline({ ...base, state: "failed", message: "incomplete" })).toEqual({ key: "chat.macMirror.apply.incomplete", tone: "alert" })
    expect(applyHeadline({ ...base, state: "failed", message: "boom" }).key).toBe("chat.macMirror.apply.failed")
    expect(refusedKey("autorun")).toBe("chat.macMirror.apply.refusedAutorun")
    expect(refusedKey("not-copied")).toBe("chat.macMirror.apply.refusedNotCopied")
  })
  it("waiting names why: the Mac is away, access is missing, access was stopped", () => {
    expect(applyHeadline({ ...base, state: "waiting", waitReason: "offline" }).key).toBe("chat.macMirror.apply.waitOffline")
    expect(applyHeadline({ ...base, state: "waiting", waitReason: "no-access" }).key).toBe("chat.macMirror.apply.waitNoAccess")
    expect(applyHeadline({ ...base, state: "waiting", waitReason: "stopped" }).key).toBe("chat.macMirror.apply.waitStopped")
    expect(waitingAction("no-access")).toBe("grant")
    expect(waitingAction("offline")).toBe("retry")
  })
  it("a conflict counts its files; a private project says why nothing was written", () => {
    const conflicts = [{ path: "a", kind: "changed-on-mac" as const, change: "changed" as const }, { path: "b", kind: "exists-on-mac" as const, change: "added" as const }]
    expect(applyHeadline({ ...base, state: "conflict", conflicts })).toEqual({ key: "chat.macMirror.apply.conflict", params: { count: 2 }, tone: "alert" })
    expect(applyHeadline({ ...base, state: "failed", message: "private-project" }).key).toBe("chat.macMirror.apply.privateProject")
    expect(applyHeadline({ ...base, state: "failed", message: "git exploded" }).key).toBe("chat.macMirror.apply.failed")
    expect(applyHeadline({ ...base, state: "failed", message: "mac-outdated" })).toEqual({ key: "chat.macMirror.apply.macOutdated", tone: "alert" })
  })
  it("words each conflict and each refusal", () => {
    expect(conflictLine({ kind: "changed-on-mac", path: "src/a.md" })).toEqual({ key: "chat.macMirror.apply.changedOnMac", params: { path: "src/a.md" } })
    expect(conflictLine({ kind: "exists-on-mac", path: "n" }).key).toBe("chat.macMirror.apply.existsOnMac")
    expect(conflictLine({ kind: "missing-on-mac", path: "m" }).key).toBe("chat.macMirror.apply.missingOnMac")
    expect(["secret", "outside", "internal", "symlink", "special", "too-large"].map((r) => refusedKey(r as never))).toHaveLength(6)
  })
})

describe("the request card", () => {
  it("scanning until the desktop reported, then ready; the final states follow the request", () => {
    const scan = { files: 1, bytes: 1, isGitRepo: false, skippedSecrets: [], skippedOther: 0 }
    expect(requestPhase({ status: "awaiting", scan: null })).toBe("scanning")
    expect(requestPhase({ status: "awaiting", scan })).toBe("ready")
    expect(requestPhase({ status: "working", scan })).toBe("working")
    expect(requestPhase({ status: "done", scan })).toBe("done")
    expect(requestPhase({ status: "declined", scan: null })).toBe("declined")
    expect(requestPhase({ status: "failed", scan: null })).toBe("failed")
  })
  it("finds the request id only in a mirror_mac_folder call that has an answer", () => {
    expect(mirrorRequestIdOf({ action: "mirror_mac_folder", path: "/Users/o/x" }, { ok: true, requestId: "r1" })).toBe("r1")
    expect(mirrorRequestIdOf({ action: "mirror_mac_folder" }, { ok: true, status: "done" })).toBeNull()
    expect(mirrorRequestIdOf({ action: "projects" }, { requestId: "r1" })).toBeNull()
    expect(mirrorRequestIdOf(undefined, undefined)).toBeNull()
    // The same answer as other engines hand it over: JSON text, MCP content
    const call = { action: "mirror_mac_folder", path: "/Users/o/x" }
    const text = JSON.stringify({ ok: true, requestId: "r2" })
    expect(mirrorRequestIdOf(call, text)).toBe("r2")
    expect(mirrorRequestIdOf(call, { content: [{ type: "text", text }] })).toBe("r2")
    expect(mirrorRequestIdOf(call, [{ type: "text", text }])).toBe("r2")
    expect(mirrorRequestIdOf(call, { result: { content: [{ type: "text", text }] } })).toBe("r2")
    expect(mirrorRequestIdOf(call, { content: [{ type: "text", text: "no request here" }] })).toBeNull()
    expect(mirrorRequestIdOf({ action: "projects" }, { content: [{ type: "text", text }] })).toBeNull()
  })
})
