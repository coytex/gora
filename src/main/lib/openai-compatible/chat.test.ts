import { expect, it } from "vitest"
import { openaiCompatibleChatInputSchema } from "./chat"
const input = { chatId: "chat", subChatId: "sub", runId: "run", userMessageId: "stable-user", providerId: "openai:fixture", model: "exact/model", prompt: "Fixture" }
// Behavioral legacy/chat coverage now uses real migrated SQLite and the AI
// SDK in durable-chat.test.ts, replacing the old mocked transcript/run map.
it("validates opaque provider/model identity and supplies the existing agent mode", () => {
  expect(openaiCompatibleChatInputSchema.parse(input)).toEqual({ ...input, mode: "agent" })
  expect(openaiCompatibleChatInputSchema.safeParse({ ...input, providerId: "codex" }).success).toBe(false)
  expect(openaiCompatibleChatInputSchema.safeParse({ ...input, providerId: "openai:../escape" }).success).toBe(false)
})
it("rejects empty stable identity, blank model and non-image attachments", () => {
  for (const patch of [{ userMessageId: "" }, { model: "  " }, { images: [{ base64Data: "AA==", mediaType: "text/plain" }] }]) {
    expect(openaiCompatibleChatInputSchema.safeParse({ ...input, ...patch }).success).toBe(false)
  }
})
it("validates document selection coordinates at the API boundary", () => {
  const documentContext = { requestId: "request", spaceId: "space", entryId: null, revision: null, markdown: "text", selection: { from: 0, to: 99 } }
  expect(openaiCompatibleChatInputSchema.safeParse({ ...input, documentContext }).success).toBe(false)
})
