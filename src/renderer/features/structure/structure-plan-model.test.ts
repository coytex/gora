import { describe, expect, it } from "vitest"
import { planStats } from "./structure-plan-model"

const card = (over: Partial<Parameters<typeof planStats>[0][number]> = {}) => ({ kind: "endpoint" as const, planned: true, inCode: false, status: "draft" as const, planState: "approved" as const, ...over })

describe("what the plan button counts", () => {
  it("counts planned cards, those already in code, those still missing, and of the missing the approved ones", () => {
    const stats = planStats([
      card(), card({ planState: "proposed" }), card({ inCode: true, status: "live" }), card({ status: "in_work" }),
      card({ planned: false, planState: null, inCode: true, status: "found" }), card({ kind: "link" }),
    ])
    expect(stats).toEqual({ total: 4, inCode: 1, missing: 2, buildable: 1 })
  })

  it("an empty plan has nothing", () => {
    expect(planStats([])).toEqual({ total: 0, inCode: 0, missing: 0, buildable: 0 })
  })
})
