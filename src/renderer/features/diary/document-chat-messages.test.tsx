import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import type { UIMessage } from "ai"
import { describe, expect, it, vi } from "vitest"

vi.mock("../agents/main/assistant-message-item", () => ({
  AssistantMessageItem: ({ message }: { message: UIMessage }) => <div data-native-message>{message.parts.map(part => part.type === "text" ? part.text : part.type).join("\n")}</div>,
}))

import { collectDocumentReceipts, DocumentAssistantMessage, prepareDocumentAssistantMessage, resolveDocumentToolPart } from "./document-chat-messages"

const message = (parts: unknown[]) => ({ id: "answer", role: "assistant", parts }) as UIMessage
const props = { status: "ready", isLastMessage: true, subChatId: "sub", chatId: "chat" }
const documentPart = (action: string, output: unknown, input: Record<string, unknown> = {}) => ({
  type: "tool-mcp.acp-ai-sdk-tools.documents", state: "result",
  input: { arguments: { action, ...input } }, output: { result: { content: [{ type: "text", text: JSON.stringify(output) }] }, error: null },
})

describe("document receipts", () => {
  it("recovers a completed patch with missing outcome only as a comparison, without guessing success or failure", () => {
    const part = { type: "tool-documents", state: "call", input: { action: "patch", entryId: "page", expectedRevision: 3, contentMarkdown: "Full proposed document" } }
    const original = message([part, documentPart("read", { id: "page", revision: 4, title: "Заметка" })])
    const before = JSON.stringify(original)
    const receipts = collectDocumentReceipts(original, { allowUnknownOutcome: true })
    expect(receipts).toHaveLength(1)
    expect(receipts[0]).toMatchObject({ title: "Заметка", action: "patch", failed: false, unknownOutcome: true, result: { entryId: "page", proposedMarkdown: "Full proposed document", comparisonOnly: true } })
    expect(receipts[0].result.error).toBeUndefined()
    expect(receipts[0].result.revision).toBeUndefined()
    expect(collectDocumentReceipts(original, { allowUnknownOutcome: false })).toEqual([])
    expect(collectDocumentReceipts(original)).toEqual([])
    expect(JSON.stringify(original)).toBe(before)
  })

  it("never treats partial appends, creates, missing identities, or still-streaming input as a full replacement", () => {
    const inputs = [
      { action: "append", entryId: "page", contentMarkdown: "Only a new paragraph" },
      { action: "create", contentMarkdown: "New page" },
      { action: "patch", contentMarkdown: "No identity" },
      { action: "patch", entryId: "page", oldText: "old", newText: "new" },
    ]
    const parts = inputs.map(input => ({ type: "tool-documents", state: "call", input }))
    parts.push({ type: "tool-documents", state: "input-streaming", input: { action: "patch", entryId: "page", contentMarkdown: "Partial JSON input" } })
    expect(collectDocumentReceipts(message(parts), { allowUnknownOutcome: true })).toEqual([])
  })

  it("treats a created subpage as a named creation receipt while metadata and source actions stay compact", () => {
    const original = message([
      documentPart("create_subpage", { id: "child", title: "Следующий этап", revision: 0, parentEntryId: "parent" }),
      documentPart("set_parent", { entryId: "child", parentEntryId: "parent" }),
      documentPart("list_children", []),
      documentPart("add_comment", { id: "comment", entryId: "child", body: "Комментарий" }),
    ])
    expect(collectDocumentReceipts(original)).toMatchObject([{ action: "create", title: "Следующий этап", result: { entryId: "child", revision: 0 } }])
    expect(collectDocumentReceipts(original)).toHaveLength(1)
  })

  it("does not turn a library audit's eleven reads into eleven open-entry buttons", () => {
    const original = message(Array.from({ length: 11 }, (_, i) => documentPart("read", { id: `page-${i % 3}`, revision: 2, title: "Заметка" })))
    const before = JSON.stringify(original)
    expect(collectDocumentReceipts(original)).toEqual([])
    expect(prepareDocumentAssistantMessage(original, "ready", true).activities).toHaveLength(11)
    expect(JSON.stringify(original)).toBe(before)
  })

  it("shows each changed entry once, using the latest revision and its actual title", () => {
    const original = message([
      documentPart("patch", { id: "song", revision: 3, title: "Песня" }),
      documentPart("read", { id: "song", revision: 3, title: "Песня" }),
      documentPart("move", { id: "song", revision: 4, title: "Песня" }),
      documentPart("move", { id: "song", revision: 4, title: "Песня" }),
      documentPart("create", { id: "note", revision: 0, title: "Новая заметка" }),
    ])
    expect(collectDocumentReceipts(original).map(({ title, action, result }) => ({ title, action, entryId: result.entryId, revision: result.revision }))).toEqual([
      { title: "Песня", action: "move", entryId: "song", revision: 4 },
      { title: "Новая заметка", action: "create", entryId: "note", revision: 0 },
    ])
  })

  it("does not mistake space, folder or unrelated tool results for document mutations", () => {
    expect(collectDocumentReceipts(message([
      documentPart("create_space", { id: "space", revision: 1 }),
      documentPart("update_folder", { id: "folder", revision: 2 }),
      { type: "tool-unrelated", state: "result", input: { action: "patch" }, output: { id: "other", revision: 2 } },
      documentPart("read_context", { entryId: "open", revision: 2 }),
    ]))).toEqual([])
  })

  it("preserves conflict proposals separately from a successful edit", () => {
    const original = message([
      documentPart("patch", { id: "page", revision: 3, title: "Название" }),
      documentPart("patch", { error: "CONFLICT", entryId: "page", proposedMarkdown: "proposal" }),
    ])
    const receipts = collectDocumentReceipts(original)
    expect(receipts).toHaveLength(2)
    expect(receipts[0]).toMatchObject({ failed: false, result: { revision: 3 } })
    expect(receipts[1]).toMatchObject({ title: "Название", failed: true, result: { proposedMarkdown: "proposal" } })
  })
})

describe("document chat message presentation", () => {
  it("restores a persisted ACP content-array failure as a localized conflict with its proposal", () => {
    const conflict = { error: "REVISION_CONFLICT", entryId: "x", proposedMarkdown: "# draft" }
    const content = [{ type: "text", text: JSON.stringify(conflict) }]
    const part = { type: "tool-documents", state: "output-error", input: { action: "patch", entryId: "x" }, errorText: JSON.stringify(content), output: content, result: content }
    expect(resolveDocumentToolPart(part)).toMatchObject({ failed: true, result: conflict })
    expect(collectDocumentReceipts(message([part]))[0]).toMatchObject({ failed: true, result: conflict })
    const html = renderToStaticMarkup(<DocumentAssistantMessage {...props} message={message([part])} />)
    expect(html).toContain("Запись уже изменена")
    expect(html).not.toContain("# draft")
    expect(html).not.toContain("REVISION_CONFLICT")
  })

  it("recovers errorText-only conflict proposals and renders one short alert instead of private JSON", () => {
    const proposedMarkdown = "PRIVATE_PROPOSAL_BODY\n".repeat(1000)
    const conflict = { error: "REVISION_CONFLICT", entryId: "page", currentRevision: 8, proposedMarkdown }
    const part = { type: "tool-mcp.acp-ai-sdk-tools.documents", state: "output-error", input: { action: "patch", entryId: "page" }, errorText: JSON.stringify(conflict) }
    const original = message([part, { ...part, toolCallId: "retry" }, documentPart("read", { id: "page", revision: 8, title: "Название" })])
    const before = JSON.stringify(original)
    expect(resolveDocumentToolPart(part)).toMatchObject({ failed: true, result: conflict })
    expect(collectDocumentReceipts(original)).toMatchObject([
      { title: "Название", failed: true, result: { entryId: "page", proposedMarkdown } },
      { title: "Название", failed: true, result: { entryId: "page", proposedMarkdown } },
    ])
    const html = renderToStaticMarkup(<DocumentAssistantMessage {...props} message={original} />)
    expect(html).toContain('role="alert"')
    expect(html).toContain("Запись уже изменена")
    expect(html).toContain("Предложенный вариант сохранён")
    expect(html.match(/Запись уже изменена/g)).toHaveLength(1)
    expect(html).not.toContain("PRIVATE_PROPOSAL_BODY")
    expect(html).not.toContain("REVISION_CONFLICT")
    expect(html.length).toBeLessThan(2500)
    expect(JSON.stringify(original)).toBe(before)
    expect(prepareDocumentAssistantMessage(original, "ready", true).activities[0].part).toBe(part)
  })

  it("prefers structured conflict errors over serialized provider errors while retaining the proposal", () => {
    const conflict = { error: "REVISION_CONFLICT", entryId: "page", proposedMarkdown: "private proposal" }
    for (const part of [
      { ...documentPart("patch", conflict), errorText: JSON.stringify(conflict) },
      { type: "tool-documents", state: "output-error", input: { action: "patch" }, error: { message: JSON.stringify(conflict) } },
    ]) {
      expect(resolveDocumentToolPart(part)).toMatchObject({ failed: true, result: conflict })
    }
  })

  it("labels personal-space source, hierarchy and comment tools with readable actions", () => {
    const actions = ["list_sources", "read_source", "list_comments", "add_comment", "resolve_comment", "create_subpage", "set_parent", "list_children"]
    expect(prepareDocumentAssistantMessage(message(actions.map(action => documentPart(action, { success: true }))), "ready", true).activities.map(activity => activity.label)).toEqual([
      "Просмотр источников", "Чтение источника", "Просмотр комментариев", "Добавление комментария", "Изменение статуса комментария", "Создание вложенной страницы", "Изменение родительской страницы", "Просмотр вложенных страниц",
    ])
  })

  it("keeps the actual ACP startup/review flood behind one collapsed summary without mutating stored parts", () => {
    const original = message([
      { type: "step-start" },
      ...Array.from({ length: 5 }, (_, i) => ({ type: `tool-mcp__server${i}__startup`, toolCallId: `startup-${i}`, state: "call", input: {} })),
      { type: "text", text: "Проверю записи.", state: "done" },
      { type: "tool-Grep", state: "call", input: { pattern: "private-query" } },
      { type: "reasoning", text: "private-thought", state: "done" },
      { type: "tool-Guardian Review", toolCallId: "review:123", state: "result", output: { review: "private-review" } },
      { type: "text", text: "Вот итоговый ответ.", state: "streaming" },
    ])
    const before = JSON.stringify(original)
    const prepared = prepareDocumentAssistantMessage(original, "ready", true)
    expect(prepared.message.parts.map(part => part.type)).toEqual(["text", "text"])
    expect(prepared.activities).toHaveLength(8)
    expect(prepared.activities.some(part => part.state === "В работе")).toBe(false)
    const html = renderToStaticMarkup(<DocumentAssistantMessage {...props} message={original} />)
    expect(html.match(/Действия агента/g)).toHaveLength(1)
    expect(html).toContain("Вот итоговый ответ.")
    expect(html).toContain("data-native-message")
    for (const hidden of ["startup-", "Grepping", "Incomplete task", "private-query", "private-thought", "private-review"]) expect(html).not.toContain(hidden)
    expect(JSON.stringify(original)).toBe(before)
  })

  it("unwraps real persisted ACP document arguments and result wrappers for receipts", () => {
    const part = { type: "tool-mcp.acp-ai-sdk-tools.documents", state: "result", input: { server: "acp-ai-sdk-tools", tool: "documents", arguments: { action: "patch", entryId: "page" } }, output: { result: { content: [{ type: "text", text: '{"id":"page","revision":7}' }] }, error: null } }
    expect(resolveDocumentToolPart(part)).toMatchObject({ input: { action: "patch", entryId: "page" }, result: { entryId: "page", revision: 7 }, failed: false })
    expect(resolveDocumentToolPart({ ...part, input: { args: { action: "move" } }, output: undefined, result: part.output }).input.action).toBe("move")
  })

  it("keeps failures visible even when there is no assistant text or details are closed", () => {
    const original = message([{ type: "tool-mcp.acp-ai-sdk-tools.documents", state: "result", input: { arguments: { action: "patch" } }, output: { result: { isError: true, content: [{ type: "text", text: '{"error":"Версия записи изменилась","entryId":"page","proposedMarkdown":"draft"}' }] }, error: null } }])
    expect(resolveDocumentToolPart(original.parts[0] as unknown as Record<string, unknown>)).toMatchObject({ failed: true, result: { entryId: "page", proposedMarkdown: "draft" } })
    const html = renderToStaticMarkup(<DocumentAssistantMessage {...props} message={original} />)
    expect(html).toContain('role="alert"')
    expect(html).toContain("Версия записи изменилась")
    expect(html).not.toContain("Действия завершены")
    expect(resolveDocumentToolPart({ state: "output-available", output: { isError: true, content: [{ type: "text", text: "Подключение прервано" }] } })).toMatchObject({ failed: true, result: { error: "Подключение прервано" } })
  })

  it("only marks current streaming work pending and preserves unknown tool details", () => {
    const original = message([{ type: "tool-UnknownFutureTool", state: "call", input: { future: true } }])
    expect(prepareDocumentAssistantMessage(original, "streaming", true).activities[0].state).toBe("В работе")
    expect(prepareDocumentAssistantMessage(original, "streaming", false).activities[0].state).toBe("Без результата")
    expect(prepareDocumentAssistantMessage(original, "ready", true).activities[0].part).toBe(original.parts[0])
    expect(renderToStaticMarkup(<DocumentAssistantMessage {...props} status="streaming" message={original} />)).toContain("ИИ работает над запросом…")
  })
})
