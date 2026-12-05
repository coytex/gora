import { expect, it } from "vitest"
import { createChatViewSnapshot, type ChatViewSnapshot } from "./chat-view-snapshot"
const state = (chatId: string, activeSubChatId: string): ChatViewSnapshot => ({chatId, activeSubChatId, openSubChatIds:[activeSubChatId], pinnedSubChatIds:[], splitPaneIds:[]})
it("retains the exact Hub conversation through code navigation without accepting foreign tabs", () => {
 const hub=createChatViewSnapshot("hub"), code=createChatViewSnapshot("code")
 const hubState=state("hub","history-86"), codeState=state("code","empty-code")
 const original=hub(hubState)
 expect(hub(codeState)).toBe(original)
 expect(hub(codeState).activeSubChatId).toBe("history-86")
 expect(code(codeState).activeSubChatId).toBe("empty-code")
 expect(code(hubState).activeSubChatId).toBe("empty-code")
 expect(hub(hubState)).toBe(original)
})
it("does not seed a new view from another owner and keeps subscriptions referentially stable", () => {
 const select=createChatViewSnapshot("new")
 const foreign=state("old","other")
 const empty=select(foreign)
 expect(empty.activeSubChatId).toBeNull()
 expect(select({...foreign})).toBe(empty)
 const own=state("new","selected")
 expect(select({...own})).toBe(select(own))
})
