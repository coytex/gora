import { describe, expect, it } from "vitest"
import { defaultAddressGuard, keyedFetch } from "../adapters/custom/guard"
import { pinnedFetch } from "../pinned-fetch"

describe("pinnedFetch", () => {
  it("refuses a private address at connect time even when the earlier check saw a public one (DNS rebinding)", async () => {
    let calls = 0
    const resolve = async () => (calls++ === 0 ? ["93.184.216.34"] : ["127.0.0.1"])
    const guarded = keyedFetch({ fetch: pinnedFetch(resolve), guard: defaultAddressGuard(resolve), auth: { scheme: "bearer" }, key: "k" } as never)
    await expect(guarded("https://rebind.example/v1/x")).rejects.toMatchObject({ message: expect.stringMatching(/public https address/) })
    expect(calls).toBe(2)
  })

  it("refuses when any answer is in the metadata or private range", async () => {
    for (const bad of [["169.254.169.254"], ["93.184.216.34", "10.0.0.5"], ["::1"], []]) {
      await expect(pinnedFetch(async () => bad)("https://x.example/")).rejects.toBeTruthy()
    }
  })

  it("does not speak plain http", async () => {
    await expect(pinnedFetch(async () => ["93.184.216.34"])("http://x.example/")).rejects.toBeTruthy()
  })
})
