import { describe, expect, it } from "vitest"
import { canAccept, decisionRowVisible, portOfUrl, sameSitePath, shouldAutoReload, versionLabel } from "../preview-version-lib"

describe("the version label", () => {
  it("says the main site for a chat without a copy and the counts for a version", () => {
    expect(versionLabel({ state: "main", added: 0, removed: 0, behind: 0 })).toEqual({ key: "chat.preview.version.main", behind: false })
    expect(versionLabel({ state: "version", added: 279, removed: 31, behind: 0 })).toEqual({ key: "chat.preview.version.own", params: { added: 279, removed: 31 }, behind: false })
  })
  it("marks a version that is behind the main site, but not an accepted one", () => {
    expect(versionLabel({ state: "version", added: 1, removed: 0, behind: 2 }).behind).toBe(true)
    expect(versionLabel({ state: "accepted", added: 0, removed: 0, behind: 0 }).key).toBe("chat.preview.version.accepted")
    expect(versionLabel({ state: "rejected", added: 5, removed: 1, behind: 0 }).key).toBe("chat.preview.version.rejected")
  })
  it("offers accept only for a version with changes", () => {
    expect(["main", "version", "unchanged", "accepted", "rejected"].filter((state) => canAccept({ state: state as never }))).toEqual(["version"])
  })
})

describe("the decision row", () => {
  const states = ["main", "version", "unchanged", "accepted", "rejected"] as const
  const visible = (state: (typeof states)[number], behind: number, extra: { working?: boolean; conflict?: boolean } = {}, hasCopy = state !== "main") =>
    decisionRowVisible({ state, behind, hasCopy }, { working: extra.working ?? false, conflict: extra.conflict ?? false })

  it("is hidden for the main site and for an unchanged version that is not behind", () => {
    expect(visible("main", 0)).toBe(false)
    expect(visible("main", 3)).toBe(false)
    expect(visible("unchanged", 0)).toBe(false)
  })
  it("is there for a version with changes, an accepted or rejected one, and an unchanged one that is behind", () => {
    expect(visible("version", 0)).toBe(true)
    expect(visible("accepted", 0)).toBe(true)
    expect(visible("rejected", 0)).toBe(true)
    expect(visible("unchanged", 2)).toBe(true)
  })
  it("a conflict always shows the row", () => {
    for (const state of states) expect(visible(state, 0, { conflict: true })).toBe(true)
  })
  it("a working agent shows the row in its own copy, but not on the main site", () => {
    expect(visible("unchanged", 0, { working: true })).toBe(true)
    expect(visible("main", 0, { working: true }, false)).toBe(false)
  })
})

describe("following the chat's copy", () => {
  it("keeps the page the owner was on when the port changes", () => {
    expect(sameSitePath("http://localhost:5330/", "http://localhost:5321/menu?x=1")).toBe("http://localhost:5330/menu?x=1")
    expect(sameSitePath("http://localhost:5330/", "https://example.com/menu")).toBe("http://localhost:5330/")
    expect(sameSitePath("http://localhost:5330/", "not a url")).toBe("http://localhost:5330/")
  })
  it("reads a port", () => {
    expect(portOfUrl("http://localhost:5330/a")).toBe(5330)
    expect(portOfUrl("http://localhost/a")).toBeNull()
    expect(portOfUrl("nope")).toBeNull()
  })
})

describe("when the preview reloads by itself", () => {
  const idle = { fingerprint: "a", working: false }
  it("takes the first status as the baseline", () => expect(shouldAutoReload(null, idle)).toBe("none"))
  it("reloads when the files changed and when a run ends", () => {
    expect(shouldAutoReload(idle, idle)).toBe("none")
    expect(shouldAutoReload(idle, { fingerprint: "b", working: true })).toBe("changed")
    expect(shouldAutoReload({ fingerprint: "b", working: true }, { fingerprint: "b", working: false })).toBe("run-ended")
  })
})

describe("a project that adds work by itself", () => {
  const base = { state: "version" as const, behind: 0, hasCopy: true, autoApply: true }
  it("never offers accept and shows the row only for an error, a conflict or a working agent", () => {
    expect(canAccept({ state: "version", autoApply: true })).toBe(false)
    expect(canAccept({ state: "version", autoApply: false })).toBe(true)
    expect(decisionRowVisible(base, { working: false, conflict: false })).toBe(false)
    expect(decisionRowVisible({ ...base, applyError: { code: "main-dirty", conflicts: [], at: 1, agentAsked: false } }, { working: false, conflict: false })).toBe(true)
    expect(decisionRowVisible(base, { working: true, conflict: false })).toBe(true)
    expect(decisionRowVisible(base, { working: false, conflict: true })).toBe(true)
  })
})
