// @vitest-environment jsdom
import { vi } from "vitest"
vi.mock("../../mentions", () => ({ useFileOpen: () => vi.fn() }))
vi.mock("../../../../lib/trpc", () => ({ trpc: {}, trpcUntypedClient: { mutation: vi.fn(), query: vi.fn() } }))
vi.mock("../../ui/git-activity-badges", () => ({ GitActivityBadges: () => null }))
vi.mock("../../../dock/use-dock", () => ({ useDock: () => ({ isShown: () => false, openPanel: vi.fn() }) }))
import { expect, it } from "vitest"
import { areMessagePropsEqual } from "../assistant-message-item"

const base = (message: any): any => ({ message, status: "streaming", isStreaming: true, isLastMessage: true, subChatId: "sc-phase", chatId: "c1" })

it("re-renders when only metadata.phase changes on an in-place mutated message", () => {
  const message: any = { id: "m-phase", role: "assistant", parts: [], metadata: {} }
  expect(areMessagePropsEqual(base(message), base(message))).toBe(false) // first render caches
  expect(areMessagePropsEqual(base(message), base(message))).toBe(true)
  message.metadata = { phase: "tools" }
  expect(areMessagePropsEqual(base(message), base(message))).toBe(false)
  expect(areMessagePropsEqual(base(message), base(message))).toBe(true)
  message.metadata.phase = "thinking"
  expect(areMessagePropsEqual(base(message), base(message))).toBe(false)
})
