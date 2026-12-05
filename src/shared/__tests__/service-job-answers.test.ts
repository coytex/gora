import { describe, expect, it } from "vitest"
import { claudeResumeSessionId } from "../claude-session"
import { isEngineAnswer, isServiceJobNote } from "../service-jobs"
import { prepareClaudeSessionTurn } from "../../main/lib/claude/session"
import { handoffTranscript } from "../../main/lib/engines/handoff"
import { compatibleHistory } from "../../main/lib/openai-compatible/runtime"
import { lastAssistantMessageKey, pendingPlanMessageKey } from "../../main/lib/project-orchestrator/chat-attention"
import { extractAssistantTextFromMessages } from "../../main/lib/project-orchestrator/brief"
import { lastAnswerOfAnotherEngine, resumeSessionIdFor } from "../../main/lib/engines/acp/definitions"

const SESSION = "11111111-2222-3333-4444-555555555555"
const user = { id: "u1", role: "user", parts: [{ type: "text", text: "Group the actions" }] }
const answer = { id: "a1", role: "assistant", parts: [{ type: "text", text: "Done, 7 groups" }], metadata: { provider: "claude-code", sessionId: SESSION, sdkMessageUuid: SESSION, shouldResume: true } }
const note = { id: "service-job:r1", role: "assistant", parts: [{ type: "text", text: "[Gora] Background job: Group (finished)" }], metadata: { gora: "service-job", origin: { kind: "agent", from: "Gora", status: "info" }, serviceJob: { runId: "r1", kind: "k", title: "Group", status: "done" } } }

describe("a background-job note is not an engine answer", () => {
  it("the predicate", () => {
    expect(isServiceJobNote(note)).toBe(true)
    expect(isServiceJobNote(answer)).toBe(false)
    expect(isEngineAnswer(note)).toBe(false)
    expect(isEngineAnswer(answer)).toBe(true)
    expect(isEngineAnswer(user)).toBe(false)
    expect(isEngineAnswer(null)).toBe(false)
  })

  it("Claude still resumes the session of the real last answer when a note follows it", () => {
    expect(claudeResumeSessionId([user, answer])).toBe(SESSION)
    expect(claudeResumeSessionId([user, answer, note])).toBe(SESSION)
    const turn = prepareClaudeSessionTurn({ messages: [user, answer, note], prompt: "next", requestedSessionId: undefined, storedSessionId: undefined } as never)
    expect(turn.sessionOptions).toMatchObject({ resume: SESSION, resumeSessionAt: SESSION })
    expect(turn.history).toBe("")
  })

  it("the handoff and the API-agent history never contain the note", () => {
    const handoff = handoffTranscript([user, answer, note])
    expect(handoff.inline).toContain("Done, 7 groups")
    expect(handoff.inline).not.toContain("Background job")
    const history = compatibleHistory([user, answer, note, { id: "u2", role: "user", parts: [{ type: "text", text: "thanks" }] }])
    expect(history.map((m) => m.role)).toEqual(["user", "assistant", "user"])
    expect(JSON.stringify(history)).not.toContain("Background job")
  })

  it("the ACP session lookups are not fooled either: a note neither hides the stored session nor counts as another engine's answer", () => {
    const kimi = { ...answer, metadata: { provider: "kimi", sessionId: "kimi-session-1" } }
    expect(lastAnswerOfAnotherEngine("kimi" as never, [user, kimi, note])).toBe(-1)
    expect(resumeSessionIdFor("kimi" as never, [user, kimi, note], undefined, {} as never)).toBe("kimi-session-1")
  })

  it("the pending plan, the attention key and the closing words skip the note", () => {
    const plan = { id: "p1", role: "assistant", parts: [{ type: "tool-ExitPlanMode", output: { ok: true } }] }
    expect(pendingPlanMessageKey([user, plan, note] as never)).toBe("p1")
    expect(lastAssistantMessageKey([user, answer, note] as never)).toBe("a1")
    expect(extractAssistantTextFromMessages([user, answer, note])).toContain("Done, 7 groups")
  })
})
