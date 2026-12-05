// @vitest-environment jsdom
/** A chat of a project in the sidebar: one line, a dot instead of «ждёт вас», the age only for recent chats. */
import { Provider, createStore } from "jotai"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, expect, it, vi } from "vitest"

vi.mock("../../../lib/trpc", () => ({ trpc: {}, trpcUntypedClient: { mutation: vi.fn(), query: vi.fn() } }))
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { info: vi.fn(), error: vi.fn(), success: vi.fn() }) }))

import { TooltipProvider } from "../../../components/ui/tooltip"
import { ProjectChatRow, type ProjectChatRowProps } from "../project-chat-row"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

const HOUR = 3_600_000

function props(over: Partial<ProjectChatRowProps> = {}, updatedAgo = 6 * 24 * HOUR): ProjectChatRowProps {
  return {
    chat: { id: "c1", name: "Добавь на сайт короткий блок про доставку и карту, пожалуйста", branch: null, updatedAt: new Date(Date.now() - updatedAgo), projectId: "p1" },
    globalIndex: 0, isSelected: false, isFocused: false, isLoading: false, hasUnseenChanges: false, hasPendingPlan: false, hasPendingQuestion: false,
    isJustCreated: false, onOpen: vi.fn(), onArchive: vi.fn(), onRename: vi.fn(), onCopyBranch: vi.fn(), onDelete: vi.fn(),
    onMouseEnter: vi.fn(), onMouseLeave: vi.fn(), nameRefCallback: vi.fn(), formatTime: () => "6 дн",
    ...over,
  }
}

async function render(p: ProjectChatRowProps) {
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(<Provider store={createStore()}><TooltipProvider><ProjectChatRow {...p} /></TooltipProvider></Provider>))
  return document.querySelector("[data-chat-item]") as HTMLElement
}

it("keeps the title to one line", async () => {
  const row = await render(props())
  const name = row.querySelector("span.flex-1") as HTMLElement
  expect(name.className).toContain("truncate")
  expect(name.className).not.toContain("line-clamp")
})

it("«ждёт вас» is a warm dot with an accessible name, not text under the title", async () => {
  const row = await render(props({ resultState: "waiting" }))
  expect(row.textContent).not.toContain("ждёт вас")
  expect(row.querySelector('[role="img"][aria-label="ждёт вас"]')).not.toBeNull()
  expect(row.querySelector("[data-testid=chat-state]")).toBeNull()
  expect(row.title).toContain("ждёт вас")
})

it("shows no age for an old chat (it is in the tooltip) and the age for one touched today", async () => {
  const old = await render(props())
  expect(old.textContent).not.toContain("6 дн")
  expect(old.title).toContain("6 дн")
  await act(async () => root!.unmount())
  document.body.innerHTML = ""
  const fresh = await render(props({ formatTime: () => "5 мин" }, 5 * 60_000))
  expect(fresh.textContent).toContain("5 мин")
})
