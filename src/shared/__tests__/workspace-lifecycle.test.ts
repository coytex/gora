import { describe, expect, it } from "vitest"
import {
  isArchivableLegacyHubDuplicate,
  shouldClearStaleSelectedWorkspace,
} from "../workspace-lifecycle"

describe("workspace lifecycle edges", () => {
  it("never treats a normal Home workspace as an archivable Hub duplicate", () => {
    expect(isArchivableLegacyHubDuplicate({ kind: "workspace" })).toBe(false)
    expect(isArchivableLegacyHubDuplicate({ kind: "hub" })).toBe(true)
  })

  it("clears only stale workspace selection after loading", () => {
    expect(
      shouldClearStaleSelectedWorkspace({
        selectedWorkspaceId: "stale",
        activeWorkspaceIds: ["active"],
        activeWorkspacesLoaded: true,
      }),
    ).toBe(true)
    expect(
      shouldClearStaleSelectedWorkspace({
        selectedWorkspaceId: "active",
        activeWorkspaceIds: ["active"],
        activeWorkspacesLoaded: true,
      }),
    ).toBe(false)
    expect(
      shouldClearStaleSelectedWorkspace({
        selectedWorkspaceId: "pending",
        activeWorkspaceIds: [],
        activeWorkspacesLoaded: false,
      }),
    ).toBe(false)
  })
})
