import { describe, expect, it } from "vitest"
import { createHeadlessContext } from "../../trpc"
import { modulesRouter } from "../../trpc/routers/modules"

describe("modules.remove", () => {
  it("refuses a module that can only be turned off", async () => {
    const caller = modulesRouter.createCaller(createHeadlessContext("test"))
    for (const id of ["today", "memory", "files"] as const) await expect(caller.remove({ id, confirm: true })).rejects.toMatchObject({ code: "BAD_REQUEST" })
  })
})
