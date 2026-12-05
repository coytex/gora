import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { appendServiceJobContext, serviceJobContext } from "../../../../shared/service-jobs"

const engine = readFileSync(join(__dirname, "../../runs/engine.ts"), "utf8")

describe("what the main agent is told about ended jobs", () => {
  it("is appended to the prompt the model sees, after the owner's words", () => {
    const context = serviceJobContext([{ runId: "r", kind: "structure.groups", title: "Group", status: "done", summary: "7 groups" }])!
    const prompt = appendServiceJobContext("Add a discount to orders", context)
    expect(prompt.startsWith("Add a discount to orders\n\n[Gora background jobs]")).toBe(true)
    expect(prompt).toContain("structure.groups")
    expect(prompt).toContain("7 groups")
    expect(appendServiceJobContext("hi", null)).toBe("hi")
  })

  // The engine admission cannot run without a database and a provider; these pin the wiring the rules depend on.
  it("a turn reads the pending context of its chat, hands it to the engine only and marks it told once the run is accepted", () => {
    expect(engine).toContain("pendingServiceJobContext(input.chatId)")
    // the Hub and document chats have no jobs
    expect(engine).toMatch(/scope\.hub \|\| scope\.document \? null : pendingServiceJobContext/)
    // the engine's prompt carries it; the stored user message is built from the prompt without it
    expect(engine).toContain("turn.input = { ...turn.input, prompt: appendServiceJobContext(turn.input.prompt, context.serviceJobContext) }")
    const build = engine.slice(engine.indexOf("const userMessage = buildUserMessage("), engine.indexOf("// Service jobs that ended since the main agent last ran"))
    expect(build).not.toContain("serviceJobContext")
    expect(build).not.toContain("jobContext")
    // told for good only when the turn completed; any other end (failed, cancelled, a resend) hands the lines back
    expect(engine).toContain("if (started.deduplicated) jobContext?.release()")
    expect(engine).toContain('if (outcome?.status === "completed") context.serviceJobClaim?.commit()')
    expect(engine).toContain("else context.serviceJobClaim?.release()")
    expect(engine).not.toContain("jobContext?.commit()")
  })
})
