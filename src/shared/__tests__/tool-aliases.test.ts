import { describe, expect, it } from "vitest"
import { aliasToolPart, canonicalToolAlias, todosFromAcp, withFilePath } from "../tool-aliases"
import { normalizeCodexToolPart } from "../codex-tool-normalizer"

describe("canonicalToolAlias", () => {
  it("maps the names Kimi and Codex use to the canonical tools", () => {
    expect(canonicalToolAlias("FetchURL")).toBe("WebFetch")
    expect(canonicalToolAlias("TodoList")).toBe("TodoWrite")
    expect(canonicalToolAlias("ReadMediaFile")).toBe("Read")
    expect(canonicalToolAlias("Web search")).toBe("WebSearch")
    expect(canonicalToolAlias("View Image /abs/path/mark.png")).toBe("Read")
    expect(canonicalToolAlias("Find")).toBe("Glob")
    expect(canonicalToolAlias("grep")).toBe("Grep")
    expect(canonicalToolAlias("bash")).toBe("Bash")
    expect(canonicalToolAlias("Compact conversation")).toBe("Compact")
    expect(canonicalToolAlias("Agent")).toBe("Task")
  })

  it("leaves unknown names and canonical ones alone", () => {
    expect(canonicalToolAlias("Workflow")).toBeNull()
    expect(canonicalToolAlias("Editing files")).toBeNull()
    expect(canonicalToolAlias("Interact with subagent x")).toBeNull()
    expect(canonicalToolAlias("Read")).toBeNull()
  })
})

describe("aliasToolPart", () => {
  it("returns the same object when there is nothing to change", () => {
    const part = { type: "tool-Bash", toolCallId: "a", input: { command: "ls" } }
    expect(aliasToolPart(part)).toBe(part)
    const edit = { type: "tool-Edit", toolCallId: "b", input: { file_path: "/a.ts" } }
    expect(aliasToolPart(edit)).toBe(edit)
  })

  it("gives a Kimi Edit its file_path", () => {
    const part = { type: "tool-Edit", toolCallId: "e", input: { path: "src/a.ts", old_string: "a", new_string: "b" } }
    expect((aliasToolPart(part) as any).input).toMatchObject({ file_path: "src/a.ts", old_string: "a" })
    expect(withFilePath({ file_path: "/x", path: "y" })).toEqual({ file_path: "/x", path: "y" })
  })

  it("turns FetchURL into WebFetch and TodoList into the todo card's shape", () => {
    const fetch = aliasToolPart({ type: "tool-FetchURL", toolCallId: "f", input: { url: "https://example.com" } }) as any
    expect(fetch.type).toBe("tool-WebFetch")
    expect(fetch.input.url).toBe("https://example.com")
    const todo = aliasToolPart({ type: "tool-TodoList", toolCallId: "t", input: { todos: [{ title: "A", status: "done" }, { title: "B", status: "in_progress" }, { title: "C", status: "pending" }] } }) as any
    expect(todo.type).toBe("tool-TodoWrite")
    expect(todo.input.todos).toEqual([
      { content: "A", status: "completed" },
      { content: "B", status: "in_progress" },
      { content: "C", status: "pending" },
    ])
    expect(todosFromAcp("nope")).toEqual([])
  })

  it("reads media files and viewed images as Read with an image flag", () => {
    const media = aliasToolPart({ type: "tool-ReadMediaFile", toolCallId: "m", input: { path: "/p/a.png" } }) as any
    expect(media).toMatchObject({ type: "tool-Read", input: { file_path: "/p/a.png", _media: true } })
    const view = aliasToolPart({ type: "tool-View Image /p/b.png", toolCallId: "v", input: {} }) as any
    expect(view).toMatchObject({ type: "tool-Read", input: { file_path: "/p/b.png", _media: true } })
  })

  it("splits a Codex web search into a search and an opened page", () => {
    const open = aliasToolPart({ type: "tool-Web search", toolCallId: "w", input: { query: "https://e.com", action: { type: "openPage", url: "https://e.com" } } }) as any
    expect(open).toMatchObject({ type: "tool-WebFetch", input: { url: "https://e.com" } })
    const search = aliasToolPart({ type: "tool-Web search", toolCallId: "w2", input: { action: { type: "search", query: "kotlin flows" } } }) as any
    expect(search).toMatchObject({ type: "tool-WebSearch", input: { query: "kotlin flows" } })
  })

  it("maps Kimi's Agent to a subagent card", () => {
    const task = aliasToolPart({ type: "tool-Agent", toolCallId: "a", input: { subagent_type: "explore", description: "Security review", prompt: "Review it" } }) as any
    expect(task).toMatchObject({ type: "tool-Task", input: { subagent_type: "explore", description: "Security review", prompt: "Review it" } })
  })
})

describe("Kimi Edit through the codex normalizer", () => {
  it("names the edited file: path becomes file_path (Edit, Write)", () => {
    const edit = normalizeCodexToolPart({
      type: "tool-Edit",
      toolCallId: "0:e",
      state: "result",
      input: { toolCallId: "0:e", toolName: "Editing src/core/types.ts", args: { path: "src/core/types.ts", old_string: "a", new_string: "b" } },
      output: "Replaced 1 occurrence",
    }) as any
    expect(edit.input.file_path).toBe("src/core/types.ts")
    expect(edit.input.old_string).toBe("a")
    const write = normalizeCodexToolPart({
      type: "tool-Write",
      toolCallId: "0:w",
      input: { toolCallId: "0:w", toolName: "Writing a.ts", args: { path: "a.ts", content: "x" } },
    }) as any
    expect(write.input.file_path).toBe("a.ts")
  })
})
