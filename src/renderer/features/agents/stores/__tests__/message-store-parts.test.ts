/**
 * The message store keeps the object of a tool part that has its outcome (perf plan #5).
 *
 * The AI SDK hands over a fresh deep clone of the streaming message on every chunk, and the store
 * used to re-create every part on every sync, so each tool component's memo comparator ran (and
 * serialised the part) up to 20 times a second. A finished tool now keeps its stored object; a part
 * that really changed still gets a new one.
 */
import { createStore } from "jotai"
import { afterEach, describe, expect, it, vi } from "vitest"
import { getPerChatMessageKey, messageAtomFamily, syncMessagesWithStatusAtom, type Message } from "../message-store"

const SUB = "sub-parts"
const BIG = "x".repeat(200_000)

function turn(extra: any[] = []): Message[] {
  return [
    { id: "u1", role: "user", parts: [{ type: "text", text: "прочитай" }] },
    {
      id: "a1",
      role: "assistant",
      parts: [
        { type: "step-start" },
        { type: "tool-Read", toolCallId: "r1", state: "output-available", input: { file_path: "/a.ts" }, output: { content: BIG } },
        { type: "tool-Bash", toolCallId: "b1", state: "output-error", input: { command: "false" }, errorText: "exit 1" },
        { type: "text", text: "Смотрю дальше", state: "streaming" },
        ...extra,
      ],
    },
  ]
}

function sync(store: ReturnType<typeof createStore>, messages: Message[], status = "streaming") {
  // What useChat hands over: a new snapshot of the streaming message on every chunk.
  store.set(syncMessagesWithStatusAtom, { messages: structuredClone(messages), status, subChatId: SUB, updateGlobal: false })
  return store.get(messageAtomFamily(getPerChatMessageKey(SUB, "a1")))!.parts!
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("syncMessagesWithStatusAtom: part identity", () => {
  it("a finished tool part keeps its object across syncs; text and unfinished tools get new ones", () => {
    const store = createStore()
    const running = { type: "tool-Bash", toolCallId: "b2", state: "input-available", input: { command: "sleep 9" } }
    const first = sync(store, turn([running]))
    const second = sync(store, turn([running]))
    expect(second).not.toBe(first)
    expect(second[1]).toBe(first[1]) // Read, output-available
    expect(second[2]).toBe(first[2]) // Bash, output-error
    expect(second[3]).not.toBe(first[3]) // text
    expect(second[4]).not.toBe(first[4]) // still running
    expect(second[1]!.output.content).toBe(BIG)
  })

  it("a tool that finishes gets a new object once, then keeps it", () => {
    const store = createStore()
    const pending = { type: "tool-Bash", toolCallId: "b2", state: "input-available", input: { command: "ls" } }
    const done = { ...pending, state: "output-available", output: { stdout: "a\nb", exitCode: 0 } }
    const first = sync(store, turn([pending]))
    const second = sync(store, turn([done]))
    const third = sync(store, turn([done]))
    expect(second[4]).not.toBe(first[4])
    expect(second[4]!.state).toBe("output-available")
    expect(third[4]).toBe(second[4])
  })

  it("a finished part that changes afterwards is replaced, not shown stale", () => {
    const store = createStore()
    const base = sync(store, turn())

    const longer = turn()
    longer[1]!.parts![1]!.output = { content: BIG + "more" }
    const afterOutput = sync(store, longer)
    expect(afterOutput[1]).not.toBe(base[1])
    expect(afterOutput[1]!.output.content).toHaveLength(BIG.length + 4)
    expect(afterOutput[2]).toBe(base[2])

    const otherError = turn()
    otherError[1]!.parts![2]!.errorText = "exit 2"
    expect(sync(store, otherError)[2]!.errorText).toBe("exit 2")

    const answered = turn([{ type: "tool-AskUserQuestion", toolCallId: "q1", state: "result", input: { questions: [] }, result: { answers: {} } }])
    const before = sync(store, answered)
    answered[1]!.parts![4]!.result = { answers: { q: "да" } }
    const after = sync(store, answered)
    expect(after[4]).not.toBe(before[4])
    expect(after[4]!.result).toEqual({ answers: { q: "да" } })
  })

  it("another tool call at the same position is not mistaken for the stored one", () => {
    const store = createStore()
    const first = sync(store, turn())
    const rewound = turn()
    rewound[1]!.parts![1] = { type: "tool-Read", toolCallId: "r9", state: "output-available", input: { file_path: "/a.ts" }, output: { content: BIG } }
    const second = sync(store, rewound)
    expect(second[1]).not.toBe(first[1])
    expect(second[1]!.toolCallId).toBe("r9")
  })

  it("serialises nothing for messages the AI SDK did not replace, nor for the streaming one", () => {
    const store = createStore()
    const older: Message = {
      id: "a0",
      role: "assistant",
      // A message that ends in a tool part: its input used to be serialised on every sync.
      parts: [{ type: "tool-Write", toolCallId: "w0", state: "output-available", input: { file_path: "/big.md", content: BIG }, output: "ok" }],
      metadata: { outputTokens: 10 },
    }
    const streaming = structuredClone(turn()[1]!)
    streaming.parts!.push({ type: "tool-Write", toolCallId: "w1", state: "input-streaming", input: { file_path: "/b.md", content: BIG } })
    const messages = [turn()[0]!, older, streaming]
    const run = () =>
      store.set(syncMessagesWithStatusAtom, {
        // Same objects for the older messages, a new snapshot of the last one: what the SDK does per chunk.
        messages: [messages[0]!, messages[1]!, structuredClone(streaming)],
        status: "streaming",
        subChatId: SUB,
        updateGlobal: false,
      })
    run()
    run() // the first sync of an older message records its state once
    const stringify = vi.spyOn(JSON, "stringify")
    for (let i = 0; i < 20; i++) run()
    expect(stringify).not.toHaveBeenCalled()
  })
})
