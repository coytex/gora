import { describe, expect, it } from "vitest"
import { resolveContextUsage } from "../context-usage"

const note = { id: "n", role: "assistant", parts: [{ type: "text", text: "[Gora] Background job: Группировка действий по смыслу (failed): Модель не ответила за 2 минуты" }], metadata: { gora: "service-job" } }

describe("the context meter and a background-job note", () => {
  it("a chat holding only a note has an empty context: nothing was sent to a model", () => {
    expect(resolveContextUsage([note], "claude-code")).toMatchObject({ tokens: 0, estimated: false })
  })
  it("a note adds nothing to the estimate of a real chat", () => {
    const real = [{ id: "u", role: "user", parts: [{ type: "text", text: "привет" }] }]
    expect(resolveContextUsage([...real, note], "claude-code").tokens).toBe(resolveContextUsage(real, "claude-code").tokens)
  })
})
