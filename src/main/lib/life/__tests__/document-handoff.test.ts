import { expect, it } from "vitest"
import { documentConversationExcerpt } from "../document-handoff"
import { codexSessionId } from "../../codex-session"
it("extracts only user/assistant text, excludes tools and metadata, and bounds the latest transcript", () => {
 const text=documentConversationExcerpt(JSON.stringify([
  {role:"user",parts:[{type:"text",text:"question"},{type:"tool-call",input:"SECRET_TOOL"}],metadata:{secret:"SECRET_META"}},
  {role:"assistant",content:"answer"},{role:"tool",content:"SECRET_RESULT"},
  {role:"assistant",parts:[{type:"text",text:"last"}]}]))
 expect(text).toContain("question");expect(text).toContain("answer");expect(text).toContain("last")
 expect(text).not.toContain("SECRET")
 const bounded=documentConversationExcerpt(JSON.stringify([{role:"user",content:"x".repeat(100000)},{role:"assistant",content:"newest"}]))
 expect(bounded.length).toBeLessThanOrEqual(16000);expect(bounded).toContain("newest")
 expect(documentConversationExcerpt("invalid")).toBe("")
})
it("never resumes a foreign provider session, including explicitly requested IDs", () => {
 const messages=[{role:"assistant",metadata:{provider:"codex",sessionId:"codex-own"}},{role:"assistant",metadata:{provider:"kimi",sessionId:"foreign"}}]
 expect(codexSessionId(messages,"foreign")).toBe("codex-own")
 expect(codexSessionId(messages)).toBe("codex-own")
 expect(codexSessionId([messages[1]],"foreign")).toBeUndefined()
 expect(codexSessionId([{role:"assistant",metadata:{model:"gpt-5.3-codex/high",sessionId:"legacy"}}])).toBe("legacy")
 expect(codexSessionId([{role:"assistant",metadata:{model:"opus",sessionId:"claude"}}])).toBeUndefined()
})

import { it as itCtx, expect as expectCtx } from "vitest"
itCtx("leaves out messages the owner took out of the context", () => {
  const text = documentConversationExcerpt(JSON.stringify([
    { role: "user", content: "secret-hidden", metadata: { contextExcluded: true } },
    { role: "user", content: "kept" },
  ]))
  expectCtx(text).toContain("kept")
  expectCtx(text).not.toContain("secret-hidden")
})
