import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const src = (path: string) => readFileSync(join(__dirname, "../../../../", path), "utf8")

describe("wiring of the chat open path", () => {
  it("the chat view reads the row and per-tab transcripts, never `chats.get` directly, and builds a Chat only from a loaded transcript", () => {
    const view = src("features/agents/main/active-chat.tsx")
    expect(view).toContain("useChatOpen(chatId, wantedIds)")
    expect(view).not.toContain("useChatDetail")
    expect(view).toMatch(/transcriptReady === false\) return null/)
    expect(view).toContain("ChatOpenSkeleton")
    expect(view).toContain("RefreshDot")
    expect(view).toContain("noteLiveTranscript")
    // the old bare placeholder is gone
    expect(src("features/dashboard/hub-chat-view.tsx")).not.toContain('t("hub.chat.opening")')
  })

  it("the content area asks the row only (its name); it must not pull every transcript a second time", () => {
    const content = src("features/agents/ui/agents-content.tsx")
    expect(content).toContain("useChatMeta(selectedChatId)")
    expect(content).not.toContain("useChatDetail")
  })

  it("hover prefetch is on, and is the bounded prefetcher, not a `chats.get` prefetch", () => {
    const sidebar = src("features/sidebar/agents-sidebar.tsx")
    expect(sidebar).not.toContain("ENABLE_CHAT_HOVER_PREFETCH")
    expect(sidebar).toContain("chatPrefetch.intent(chatId)")
    expect(sidebar).toContain("chatPrefetch.cancel()")
    expect(sidebar).not.toContain("chats.get.prefetch")
    expect(src("features/project-orchestrator/project-chat-row.tsx")).toContain("onPrefetchIntent?.(chat.id, true)")
  })

  it("a long transcript shows the earlier-messages row above the feed", () => {
    expect(src("features/agents/main/chat-view-inner.tsx")).toContain("<EarlierMessagesRow")
  })

  it("the cache is wiped when the server is left and installed once per window", () => {
    expect(src("components/dialogs/settings-tabs/agents-server-runtime-tab.tsx")).toContain("clearTranscriptCache()")
    expect(src("components/server-offline-screen.tsx")).toContain("clearTranscriptCache()")
    expect(src("App.tsx")).toContain("installTranscriptLifecycle()")
  })
})
