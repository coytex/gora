import { describe, expect, it } from "vitest"
import { toOverviewTask } from "../task-summary"

describe("toOverviewTask", () => {
  it("carries currentStep and lastStep next to the sidebar fields", () => {
    const step = { tool: "Bash", label: "npm test", at: 5 }
    const out = toOverviewTask({ id: "t", projectId: "p", taskChatId: "c", status: "running", title: "x", brief: "heavy", currentStep: step, lastStep: step } as any)
    expect(out.currentStep).toEqual(step)
    expect(out.lastStep).toEqual(step)
    expect(out).not.toHaveProperty("brief")
  })
})
