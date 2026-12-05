/**
 * Memo comparators of the tool components (perf plan #5): they run for every tool part of the
 * streaming message on every render tick, so a finished tool must cost an identity check or a
 * bounded look, never a serialisation of its input and output.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  areAskUserQuestionPropsEqual,
  areExploringGroupPropsEqual,
  areTaskToolPropsEqual,
  areToolPropsEqual,
  isSettledToolPart,
  sameToolPart,
} from "../agent-tool-utils"

const BIG = "y".repeat(1_000_000)
let nextId = 0
const id = () => `call-${++nextId}`

function read(toolCallId: string, content = BIG) {
  return { type: "tool-Read", toolCallId, state: "output-available", input: { file_path: "/a.ts" }, output: { content, lines: 3 } }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("areToolPropsEqual", () => {
  it("the same part object is equal without serialising anything", () => {
    const part = read(id())
    areToolPropsEqual({ part, chatStatus: "streaming" }, { part, chatStatus: "streaming" }) // first look
    const stringify = vi.spyOn(JSON, "stringify")
    for (let i = 0; i < 100; i++) {
      expect(areToolPropsEqual({ part, chatStatus: "streaming" }, { part, chatStatus: "streaming" })).toBe(true)
    }
    expect(stringify).not.toHaveBeenCalled()
  })

  it("two snapshots of a finished tool are equal without serialising a megabyte of output", () => {
    const toolCallId = id()
    const stringify = vi.spyOn(JSON, "stringify")
    expect(areToolPropsEqual({ part: read(toolCallId) }, { part: structuredClone(read(toolCallId)) })).toBe(true)
    // A finished tool ignores chatStatus.
    expect(areToolPropsEqual({ part: read(toolCallId), chatStatus: "streaming" }, { part: read(toolCallId), chatStatus: "ready" })).toBe(true)
    expect(stringify).not.toHaveBeenCalled()
  })

  it("a finished tool whose outcome changed is not equal", () => {
    const toolCallId = id()
    const part = read(toolCallId)
    expect(areToolPropsEqual({ part }, { part: read(toolCallId, BIG + "!") })).toBe(false)
    expect(areToolPropsEqual({ part }, { part: { ...read(toolCallId), output: { content: BIG, lines: 4 } } })).toBe(false)
    expect(areToolPropsEqual({ part }, { part: { ...read(toolCallId), state: "output-error", errorText: "boom" } })).toBe(false)
    expect(areToolPropsEqual({ part }, { part: { ...read(toolCallId), output: { content: BIG, lines: 3, extra: true } } })).toBe(false)
    expect(areToolPropsEqual({ part }, { part: read(id()) })).toBe(false) // another call
  })

  it("an input is compared exactly while it streams, and serialised once per part object", () => {
    const toolCallId = id()
    const streaming = (content: string) => ({ type: "tool-Write", toolCallId, state: "input-streaming", input: { file_path: "/n.md", todo: { deep: { text: content } } } })
    const a = streaming("abc")
    const b = streaming("abd") // same shape and sizes: only an exact comparison sees it
    const c = streaming("abd")
    expect(areToolPropsEqual({ part: a, chatStatus: "streaming" }, { part: b, chatStatus: "streaming" })).toBe(false)
    const stringify = vi.spyOn(JSON, "stringify")
    expect(areToolPropsEqual({ part: b, chatStatus: "streaming" }, { part: c, chatStatus: "streaming" })).toBe(true)
    expect(stringify).toHaveBeenCalledTimes(1) // only `c`: `b` was serialised when it was the newer one
    // Pending tools follow chatStatus (spinner or not).
    expect(areToolPropsEqual({ part: c, chatStatus: "streaming" }, { part: c, chatStatus: "ready" })).toBe(false)
  })

  it("an executing tool (input complete, no output yet) is compared without serialising", () => {
    const toolCallId = id()
    const executing = () => ({ type: "tool-Bash", toolCallId, state: "input-available", input: { command: "sleep 5" } })
    const stringify = vi.spyOn(JSON, "stringify")
    expect(areToolPropsEqual({ part: executing(), chatStatus: "streaming" }, { part: executing(), chatStatus: "streaming" })).toBe(true)
    expect(
      areToolPropsEqual(
        { part: executing(), chatStatus: "streaming" },
        { part: { ...executing(), state: "output-available", output: { stdout: "" } }, chatStatus: "streaming" },
      ),
    ).toBe(false)
    expect(stringify).not.toHaveBeenCalled()
  })

  it("one object written to in place (a message the SDK has just pushed) is still noticed", () => {
    const toolCallId = id()
    const part: any = { type: "tool-Bash", toolCallId, state: "input-streaming", input: { command: "l" } }
    areToolPropsEqual({ part, chatStatus: "streaming" }, { part, chatStatus: "streaming" }) // first look
    expect(areToolPropsEqual({ part, chatStatus: "streaming" }, { part, chatStatus: "streaming" })).toBe(true)
    part.input = { command: "ls -la" }
    expect(areToolPropsEqual({ part, chatStatus: "streaming" }, { part, chatStatus: "streaming" })).toBe(false)
    part.state = "output-available"
    part.output = { stdout: "a" }
    expect(areToolPropsEqual({ part, chatStatus: "streaming" }, { part, chatStatus: "streaming" })).toBe(false)
    expect(areToolPropsEqual({ part, chatStatus: "streaming" }, { part, chatStatus: "streaming" })).toBe(true)
  })
})

describe("group and task comparators", () => {
  it("compare their parts the same bounded way", () => {
    const a = id()
    const b = id()
    const task = { type: "tool-Task", toolCallId: id(), state: "output-available", input: { description: "d" }, output: { text: BIG } }
    const stringify = vi.spyOn(JSON, "stringify")
    expect(
      areExploringGroupPropsEqual(
        { parts: [read(a), read(b)], chatStatus: "streaming", isStreaming: false },
        { parts: [read(a), read(b)], chatStatus: "streaming", isStreaming: false },
      ),
    ).toBe(true)
    expect(
      areExploringGroupPropsEqual(
        { parts: [read(a), read(b)], chatStatus: "streaming", isStreaming: false },
        { parts: [read(a), read(b, "short")], chatStatus: "streaming", isStreaming: false },
      ),
    ).toBe(false)
    expect(
      areTaskToolPropsEqual(
        { part: task, nestedTools: [read(a)], chatStatus: "streaming" },
        { part: structuredClone(task), nestedTools: [read(a)], chatStatus: "ready" },
      ),
    ).toBe(true)
    expect(stringify).not.toHaveBeenCalled()
  })
})

describe("areAskUserQuestionPropsEqual", () => {
  it("an answered question with the objects already rendered is equal without serialising", () => {
    const toolCallId = id()
    const input = { questions: [{ question: "Продолжать?" }] }
    const result = { answers: { "Продолжать?": "да" } }
    const props = { input, result, state: "result", isError: false, toolCallId }
    expect(areAskUserQuestionPropsEqual(props, props)).toBe(false) // first look renders
    const stringify = vi.spyOn(JSON, "stringify")
    expect(areAskUserQuestionPropsEqual(props, { ...props })).toBe(true)
    expect(stringify).not.toHaveBeenCalled()
    expect(areAskUserQuestionPropsEqual(props, { ...props, result: { answers: { "Продолжать?": "нет" } } })).toBe(false)
  })
})

describe("isSettledToolPart / sameToolPart", () => {
  it("settled means the outcome is in: output, an error, a denial; not a preliminary output", () => {
    expect(isSettledToolPart(read("x"))).toBe(true)
    expect(isSettledToolPart({ type: "tool-Bash", toolCallId: "x", state: "output-error", errorText: "e" })).toBe(true)
    expect(isSettledToolPart({ type: "tool-Bash", toolCallId: "x", state: "output-denied" })).toBe(true)
    expect(isSettledToolPart({ type: "tool-Bash", toolCallId: "x", state: "input-available", input: {} })).toBe(false)
    expect(isSettledToolPart({ type: "tool-Bash", toolCallId: "x", state: "input-streaming" })).toBe(false)
    expect(isSettledToolPart({ ...read("x"), preliminary: true })).toBe(false)
    expect(isSettledToolPart({ type: "text", text: "t" })).toBe(false)
  })

  it("looks at short strings exactly and at long ones by length", () => {
    const part = (stdout: string) => ({ type: "tool-Bash", toolCallId: "x", state: "output-available", input: { command: "c" }, output: { stdout, exitCode: 0 } })
    expect(sameToolPart(part("pass"), part("fail"))).toBe(false)
    expect(sameToolPart(part("pass"), part("pass"))).toBe(true)
    expect(sameToolPart(part(BIG), part(BIG.slice(1) + "z"))).toBe(true) // the documented limit
    expect(sameToolPart(part(BIG), part(BIG + "z"))).toBe(false)
  })
})
