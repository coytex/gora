import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { appendWorkspaceRuntimeEvent } from "../runtime-events"
import {
  appendSubChatMessages,
  replaceSubChatMessagesCas,
  SubChatMessageRevisionConflictError,
} from "../sub-chat-messages"
import {
  createWorkspaceIntelligenceTestDatabase,
  seedWorkspace,
} from "./test-database"

describe("workspace runtime hardening", () => {
  let sqlite: ReturnType<typeof createWorkspaceIntelligenceTestDatabase>

  beforeEach(() => {
    sqlite = createWorkspaceIntelligenceTestDatabase()
    seedWorkspace(sqlite, "workspace-a", "thread-a")
  })

  afterEach(() => {
    sqlite.close()
  })

  it("appends runtime events exactly once and forbids mutation", () => {
    const input = {
      workspaceId: "workspace-a",
      subChatId: "thread-a",
      streamKind: "cloud" as const,
      streamId: "sync-1",
      eventType: "sync.requested",
      idempotencyKey: "sync-request-v1:1",
      payload: { target: "future-provider" },
      occurredAt: new Date(1_000),
    }
    const first = appendWorkspaceRuntimeEvent(sqlite, input)
    const replay = appendWorkspaceRuntimeEvent(sqlite, input)
    expect(first.created).toBe(true)
    expect(replay.created).toBe(false)
    expect(replay.event.id).toBe(first.event.id)
    expect(() =>
      sqlite
        .prepare(
          "UPDATE workspace_runtime_events SET event_type = 'changed' WHERE id = ?",
        )
        .run(first.event.id),
    ).toThrow(/append-only/)
    expect(() =>
      sqlite
        .prepare("DELETE FROM workspace_runtime_events WHERE id = ?")
        .run(first.event.id),
    ).toThrow(/append-only/)
    sqlite.prepare("DELETE FROM chats WHERE id = ?").run("workspace-a")
    expect(
      sqlite
        .prepare("SELECT COUNT(*) AS count FROM workspace_runtime_events")
        .get(),
    ).toEqual({ count: 0 })
  })

  it("merges concurrent message appends and rejects stale replacement", () => {
    const first = appendSubChatMessages(sqlite, {
      subChatId: "thread-a",
      messages: [{ id: "message-a", role: "user" }],
    })
    expect(first.revision).toBe(1)
    expect(() =>
      replaceSubChatMessagesCas(sqlite, {
        subChatId: "thread-a",
        expectedRevision: 0,
        messages: [{ id: "stale", role: "assistant" }],
      }),
    ).toThrow(SubChatMessageRevisionConflictError)

    const second = appendSubChatMessages(sqlite, {
      subChatId: "thread-a",
      messages: [{ id: "message-b", role: "assistant" }],
    })
    expect(second.revision).toBe(2)
    // Every message written now carries metadata.createdAt (ms).
    expect(second.messages).toEqual([
      { id: "message-a", role: "user", metadata: { createdAt: expect.any(Number) } },
      { id: "message-b", role: "assistant", metadata: { createdAt: expect.any(Number) } },
    ])
  })

  it("refuses to replace a malformed stored transcript at a matching revision", () => {
    sqlite
      .prepare(
        "UPDATE sub_chats SET messages = ?, message_revision = 0 WHERE id = ?",
      )
      .run('[{"id":"recoverable"}', "thread-a")

    expect(() =>
      replaceSubChatMessagesCas(sqlite, {
        subChatId: "thread-a",
        expectedRevision: 0,
        messages: [{ id: "replacement", role: "assistant" }],
      }),
    ).toThrow()
    expect(
      sqlite
        .prepare(
          "SELECT messages, message_revision FROM sub_chats WHERE id = ?",
        )
        .get("thread-a"),
    ).toEqual({
      messages: '[{"id":"recoverable"}',
      message_revision: 0,
    })
  })

  it("merges a stale engine snapshot without clobbering a concurrent append", () => {
    appendSubChatMessages(sqlite, {
      subChatId: "thread-a",
      messages: [{ id: "history", role: "user" }],
    })
    appendSubChatMessages(sqlite, {
      subChatId: "thread-a",
      messages: [{ id: "concurrent", role: "user" }],
    })

    const completed = appendSubChatMessages(sqlite, {
      subChatId: "thread-a",
      messages: [
        { id: "history", role: "user" },
        { id: "engine-result", role: "assistant" },
      ],
    })

    expect(completed.revision).toBe(3)
    expect(completed.messages).toEqual([
      { id: "history", role: "user", metadata: { createdAt: expect.any(Number) } },
      { id: "concurrent", role: "user", metadata: { createdAt: expect.any(Number) } },
      { id: "engine-result", role: "assistant", metadata: { createdAt: expect.any(Number) } },
    ])
  })
})
