/** automations.* reads: a team member gets no prompt, target or run result of a project (or the Hub) they may not see. */
import { describe, expect, it, vi } from "vitest"

const automation = (id: string, target: { kind: "hub" } | { kind: "project"; projectId: string; chat: "new" }) => ({ id, name: id, prompt: "secret " + id, target })
const items = [
  automation("shared-a", { kind: "project", projectId: "shared", chat: "new" }),
  automation("hidden-a", { kind: "project", projectId: "hidden", chat: "new" }),
  automation("hub-a", { kind: "hub" }),
]
const finished = [
  { runId: "r1", automationId: "shared-a", projectId: "shared", result: "ok" },
  { runId: "r2", automationId: "hidden-a", projectId: "hidden", result: "SECRET" },
  { runId: "r3", automationId: "hub-a", projectId: null, result: "SECRET" },
]

vi.mock("../../../automations/store", () => ({
  AutomationError: class extends Error {},
  getAutomationStore: () => ({
    list: () => items,
    get: (id: string) => items.find((item) => item.id === id),
    runs: (id: string) => [{ id: "run-" + id, result: "SECRET" }],
    finishedSince: () => finished,
  }),
}))
vi.mock("../../../automations", () => ({ getAutomationRunner: () => ({}) }))
vi.mock("../../../project-visibility", async (orig) => ({ ...(await orig<object>()), canSeeProject: (_viewer: unknown, projectId: string | null) => projectId === "shared" }))

import { automationsRouter } from "../automations"

const as = (identity: unknown, extra: object = {}) => automationsRouter.createCaller({ getWindow: () => null, identity, ...extra } as never)
const member = as({ kind: "device", deviceId: "d1" }, { memberValue: { id: "m1", role: "member" } })
const owner = as({ kind: "local-renderer", windowId: null })

describe("automations reads are filtered for members", () => {
  it("list shows only automations on visible projects", async () => {
    expect((await member.list()).map((item) => item.id)).toEqual(["shared-a"])
    expect((await owner.list()).length).toBe(3)
  })
  it("get and runs say not found for a hidden project or the Hub, and answer for a visible one", async () => {
    await expect(member.get({ id: "hidden-a" })).rejects.toMatchObject({ code: "NOT_FOUND" })
    await expect(member.runs({ id: "hidden-a" })).rejects.toMatchObject({ code: "NOT_FOUND" })
    await expect(member.runs({ id: "hub-a" })).rejects.toMatchObject({ code: "NOT_FOUND" })
    expect((await member.runs({ id: "shared-a" })).length).toBe(1)
    expect((await owner.runs({ id: "hidden-a" })).length).toBe(1)
  })
  it("finishedSince drops runs of hidden projects and the Hub", async () => {
    expect((await member.finishedSince({ since: 0 })).map((item) => item.runId)).toEqual(["r1"])
    expect((await owner.finishedSince({ since: 0 })).length).toBe(3)
  })
})
