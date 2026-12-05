import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { installRuntime } from "../../../runtime"
import { createTestRuntime } from "../../../runtime/testing"
import {
  ActiveWorkspaceRequiredError,
  requireActiveWorkspace,
} from "../workspace-guard"
import {
  createWorkspaceIntelligenceTestDatabase,
  seedWorkspace,
} from "./test-database"

vi.mock("electron", () => ({
  app: {
    isPackaged: false,
    getPath: () => "/tmp/gora-workspace-guard-test",
  },
  BrowserWindow: class BrowserWindow {},
}))

installRuntime(createTestRuntime({ profileRoot: "/tmp/gora-workspace-guard-test" }))

describe("active workspace guard", () => {
  let sqlite: ReturnType<typeof createWorkspaceIntelligenceTestDatabase>

  beforeEach(() => {
    sqlite = createWorkspaceIntelligenceTestDatabase()
    seedWorkspace(sqlite, "workspace-active", "thread-active")
    sqlite.exec(`
      INSERT INTO chats (id, project_id, kind, archived_at) VALUES
        ('hub', 'project', 'hub', NULL),
        ('workspace-archived', 'project', 'workspace', 2000),
        ('workspace-other', 'project', 'workspace', NULL);
      INSERT INTO sub_chats (id, chat_id)
        VALUES ('thread-other', 'workspace-other');
    `)
  })

  afterEach(() => sqlite.close())

  it("accepts only active workspace rows and owned source threads", () => {
    expect(
      requireActiveWorkspace(sqlite, {
        workspaceId: "workspace-active",
        sourceSubChatId: "thread-active",
      }),
    ).toEqual({
      id: "workspace-active",
      kind: "workspace",
      archivedAt: null,
    })
    for (const workspaceId of ["hub", "workspace-archived", "missing"]) {
      expect(() =>
        requireActiveWorkspace(sqlite, { workspaceId }),
      ).toThrow(ActiveWorkspaceRequiredError)
    }
    expect(() =>
      requireActiveWorkspace(sqlite, {
        workspaceId: "workspace-active",
        sourceSubChatId: "thread-other",
      }),
    ).toThrow(/foreign_source/)
  })
})
