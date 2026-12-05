import { describe, expect, it } from "vitest"
import { createFinderRouter } from "../../trpc/routers/finder"

describe("owner-local Finder API", () => {
  it("refuses remote/internal volume control and needs a running «Gora» disk for commands", async () => {
    const router = createFinderRouter({ reveal: async () => {} })
    const remote = router.createCaller({
      identity: { kind: "device", deviceId: "paired-device" },
      getWindow: () => null,
    })
    await expect(remote.driveStatus()).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(remote.driveConnect()).rejects.toMatchObject({ code: "FORBIDDEN" })
    const local = router.createCaller({
      identity: { kind: "local-renderer", windowId: 1 },
      getWindow: () => null,
    })
    await expect(local.driveStatus()).resolves.toMatchObject({ state: "unavailable", autoMount: false })
    await expect(local.driveConnect()).rejects.toMatchObject({ code: "PRECONDITION_FAILED" })
    await expect(local.driveOpen()).rejects.toMatchObject({ code: "PRECONDITION_FAILED" })
  })
})
