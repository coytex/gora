import { afterEach, beforeEach, describe, expect, it } from "vitest"
import {
  buildAcpWorkspaceMessages,
  buildClaudeWorkspaceSystemPrompt,
  buildCodexWorkspaceMessages,
  publishPersistedWorkspaceTurn,
  registerWorkspaceEngineContextContributor,
  resolveWorkspaceEngineContext,
} from "../engine-runtime"

describe("workspace engine runtime integration", () => {
  let unregisterContributor: () => void

  beforeEach(() => {
    unregisterContributor = registerWorkspaceEngineContextContributor(
      ({ workspaceId }) =>
        workspaceId === "workspace-a" ? "Orchestrator guide: use SQLite" : "",
    )
  })

  afterEach(() => {
    unregisterContributor()
  })

  it("injects only contributed current-workspace context into real engine option builders", async () => {
    const context = await resolveWorkspaceEngineContext({
      workspaceId: "workspace-a",
      isHub: false,
    })

    expect(context).toContain("use SQLite")
    expect(
      await resolveWorkspaceEngineContext({
        workspaceId: "workspace-b",
        isHub: false,
      }),
    ).toBe("")

    const claude = buildClaudeWorkspaceSystemPrompt(
      {
        type: "preset",
        preset: "claude_code",
        append: "base",
      },
      context,
    )
    expect(claude).toEqual({
      type: "preset",
      preset: "claude_code",
      append: expect.stringContaining("use SQLite"),
    })

    const acp = buildAcpWorkspaceMessages(
      [{ role: "user", content: "ACP request" }],
      context,
    )
    const codex = buildCodexWorkspaceMessages(
      [{ role: "user", content: "Codex request" }],
      context,
    )
    expect(acp[0]).toEqual({ role: "system", content: context })
    expect(codex[0]).toEqual({ role: "system", content: context })
  })

  it("never resolves or injects workspace context for Hub", async () => {
    const context = await resolveWorkspaceEngineContext({
      workspaceId: "workspace-a",
      isHub: true,
    })
    expect(context).toBe("")
    expect(
      buildAcpWorkspaceMessages(
        [{ role: "system", content: "Hub life prompt" }],
        context,
      ),
    ).toEqual([{ role: "system", content: "Hub life prompt" }])
  })

  it("keeps Hub chats out of the context and publish paths", async () => {
    const context = await resolveWorkspaceEngineContext({
      workspaceId: "workspace-a",
      isHub: true,
    })
    const systemPrompt = buildClaudeWorkspaceSystemPrompt(
      "Hub life prompt",
      context,
    )
    const published: unknown[] = []
    const didPublish = publishPersistedWorkspaceTurn({
      workspaceId: "workspace-a",
      subChatId: "thread-a",
      engine: "claude",
      assistantMessage: {
        id: "hub-turn",
        role: "assistant",
        parts: [{ type: "text", text: "Decision: private" }],
      },
      persisted: true,
      authoritative: true,
      successful: true,
      aborted: false,
      isHub: true,
      publish: (event) => {
        published.push(event)
      },
    })

    expect(context).toBe("")
    expect(systemPrompt).toBe("Hub life prompt")
    expect(didPublish).toBe(false)
    expect(published).toEqual([])

    const workspaceContext = await resolveWorkspaceEngineContext({
      workspaceId: "workspace-a",
      isHub: false,
    })
    expect(workspaceContext).toContain("use SQLite")
    expect(
      publishPersistedWorkspaceTurn({
        workspaceId: "workspace-a",
        subChatId: "thread-a",
        engine: "claude",
        assistantMessage: {
          id: "workspace-turn",
          role: "assistant",
          parts: [{ type: "text", text: "Decision: workspace" }],
        },
        persisted: true,
        authoritative: true,
        successful: true,
        aborted: false,
        isHub: false,
        publish: (event) => {
          published.push(event)
        },
      }),
    ).toBe(true)
    expect(published).toHaveLength(1)
  })

  for (const engine of ["claude", "acp", "codex"] as const) {
    it(`publishes ${engine} only after an authoritative successful persisted workspace turn`, () => {
      const published: unknown[] = []
      const publish = (event: unknown) => {
        published.push(event)
      }
      const base = {
        workspaceId: "workspace-a",
        subChatId: "thread-a",
        engine,
        userText: "request",
        assistantMessage: {
          id: `${engine}-turn`,
          role: "assistant",
          parts: [{ type: "text", text: "Decision: Keep SQLite." }],
        },
        publish,
      }

      expect(
        publishPersistedWorkspaceTurn({
          ...base,
          persisted: true,
          authoritative: true,
          successful: true,
          aborted: false,
          isHub: false,
        }),
      ).toBe(true)
      expect(published).toHaveLength(1)

      for (const ineligible of [
        { persisted: false },
        { authoritative: false },
        { successful: false },
        { aborted: true },
        { isHub: true },
      ]) {
        expect(
          publishPersistedWorkspaceTurn({
            ...base,
            persisted: true,
            authoritative: true,
            successful: true,
            aborted: false,
            isHub: false,
            ...ineligible,
          }),
        ).toBe(false)
      }
      expect(published).toHaveLength(1)
    })
  }
})
