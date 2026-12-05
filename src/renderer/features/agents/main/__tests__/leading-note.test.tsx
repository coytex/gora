// @vitest-environment jsdom
/**
 * A background-job note belongs to no user message when it is the first thing in a chat (the project's main chat
 * opened from the Structure tab). The grouping used to drop it, so the pane stayed empty.
 */
import { Provider, createStore } from "jotai"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("../../mentions", () => ({ useFileOpen: () => vi.fn() }))
vi.mock("../../../../lib/trpc", () => ({ trpc: { subagents: { backgroundRuns: { useQuery: () => ({ data: [] }) } } }, trpcUntypedClient: { mutation: vi.fn(), query: vi.fn() } }))
vi.mock("../../ui/git-activity-badges", () => ({ GitActivityBadges: () => null }))
vi.mock("../../../dock/use-dock", () => ({ useDock: () => ({ isShown: () => false, openPanel: vi.fn() }) }))

import { TooltipProvider } from "../../../../components/ui/tooltip"
import { IsolatedMessagesSection } from "../isolated-messages-section"
import { buildMessageGroups, leadingAssistantIds, leadingAssistantIdsPerChatAtom, syncMessagesWithStatusAtom, type Message } from "../../stores/message-store"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const note = (status = "running"): Message => ({
  id: "service-job:r1", role: "assistant",
  parts: [{ type: "text", text: `[Gora] Background job: Группировка (${status})` }],
  metadata: { gora: "service-job", serviceJob: { runId: "r1", kind: "structure.groups", title: "Группировка", status } },
})
const user = (id = "u1"): Message => ({ id, role: "user", parts: [{ type: "text", text: "привет" }] })
const answer = (id = "a1"): Message => ({ id, role: "assistant", parts: [{ type: "text", text: "Здравствуйте" }] })
const roles = (messages: Message[]) => new Map(messages.map((m) => [m.id, m.role]))
const ids = (messages: Message[]) => messages.map((m) => m.id)

describe("grouping: assistant messages before the first user message", () => {
  it("the note alone, before the first turn, between turns, after the last answer, and appended mid-stream", () => {
    const alone = [note()]
    expect(leadingAssistantIds(ids(alone), roles(alone))).toEqual(["service-job:r1"])
    expect(buildMessageGroups(ids(alone), roles(alone))).toEqual([])

    const before = [note(), user(), answer()]
    expect(leadingAssistantIds(ids(before), roles(before))).toEqual(["service-job:r1"])
    expect(buildMessageGroups(ids(before), roles(before))).toEqual([{ userMsgId: "u1", assistantMsgIds: ["a1"] }])

    const between = [user("u1"), answer("a1"), note(), user("u2"), answer("a2")]
    expect(leadingAssistantIds(ids(between), roles(between))).toEqual([])
    expect(buildMessageGroups(ids(between), roles(between))[0]).toEqual({ userMsgId: "u1", assistantMsgIds: ["a1", "service-job:r1"] })

    const after = [user(), answer(), note()]
    expect(buildMessageGroups(ids(after), roles(after))[0]!.assistantMsgIds).toEqual(["a1", "service-job:r1"])

    const midStream = [user(), note(), answer()]
    expect(buildMessageGroups(ids(midStream), roles(midStream))[0]!.assistantMsgIds).toEqual(["service-job:r1", "a1"])
  })

  it("the atom follows the store and keeps its identity while nothing changes", () => {
    const store = createStore()
    const sync = (messages: Message[]) => store.set(syncMessagesWithStatusAtom, { messages: structuredClone(messages), status: "ready", subChatId: "sc-lead", updateGlobal: false })
    sync([note()])
    const first = store.get(leadingAssistantIdsPerChatAtom("sc-lead"))
    expect(first).toEqual(["service-job:r1"])
    sync([note("done")])
    expect(store.get(leadingAssistantIdsPerChatAtom("sc-lead"))).toBe(first)
    sync([note("done"), user()])
    expect(store.get(leadingAssistantIdsPerChatAtom("sc-lead"))).toEqual(["service-job:r1"])
  })
})

let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

async function renderSection(messages: Message[], subChatId: string) {
  const store = createStore()
  const host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  await act(async () => {
    store.set(syncMessagesWithStatusAtom, { messages: structuredClone(messages), status: "ready", subChatId, updateGlobal: false })
    root!.render(
      <Provider store={store}>
        <TooltipProvider>
          <IsolatedMessagesSection
            subChatId={subChatId}
            chatId="c1"
            UserBubbleComponent={() => <div data-user-bubble />}
            ToolCallComponent={() => null}
            MessageGroupWrapper={({ children }) => <div data-group>{children}</div>}
            toolRegistry={{}}
          />
        </TooltipProvider>
      </Provider>,
    )
  })
  return host
}

describe("IsolatedMessagesSection with a note and no user message", () => {
  it("draws the row when the note is the only message of the chat", async () => {
    const host = await renderSection([note()], "sc-only")
    expect(host.querySelector("[data-leading-messages] [data-service-job-note]")).not.toBeNull()
    expect(host.textContent).toContain("Фоновая задача:")
    expect(host.querySelector("[data-user-bubble]")).toBeNull()
  })

  it("draws the row above the first turn, and a later note inside its turn", async () => {
    const host = await renderSection([note(), user(), answer(), { ...note("done"), id: "service-job:r2" }], "sc-mixed")
    const rows = host.querySelectorAll("[data-service-job-note]")
    expect(rows).toHaveLength(2)
    expect(host.querySelector("[data-leading-messages]")!.contains(rows[0]!)).toBe(true)
    expect(host.querySelector("[data-group]")!.contains(rows[1]!)).toBe(true)
  })
})
