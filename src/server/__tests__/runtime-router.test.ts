/**
 * `runtime.whoami` exposes the transfer id the profile was created by
 * (hub_runtime "transfer:id", 5.2) so the desktop can compare it with its
 * local fence before carrying UI state over; null without one. Plain vitest.
 */
import { describe, expect, it } from "vitest"
import { createHeadlessContext, router } from "../../main/lib/trpc"
import { createNodeEventSink } from "../../main/runtime/node/events"
import { SERVER_PROTOCOL_VERSION, type ServerHealth } from "../../shared/server-protocol"
import type { DeviceRegistry } from "../auth"
import { createRuntimeRouter } from "../runtime-router"

const health = (): ServerHealth => ({ serverId: "srv-1", profileId: "prof-1", protocolVersion: SERVER_PROTOCOL_VERSION, leaseEpoch: 2 })
const registry = {} as DeviceRegistry

describe("runtime.whoami transfer id", () => {
  it("returns the transfer id the server reads from hub_runtime", async () => {
    const caller = router({ runtime: createRuntimeRouter({ registry, health, events: createNodeEventSink(), transferId: () => "t-0001" }) })
      .createCaller(createHeadlessContext("test"))
    await expect(caller.runtime.whoami()).resolves.toMatchObject({
      identity: { kind: "internal", source: "test" },
      serverId: "srv-1",
      profileId: "prof-1",
      transferId: "t-0001",
    })
  })

  it("returns null without a transfer (no dependency, or an empty key)", async () => {
    const without = router({ runtime: createRuntimeRouter({ registry, health, events: createNodeEventSink() }) }).createCaller(
      createHeadlessContext("test"),
    )
    await expect(without.runtime.whoami()).resolves.toMatchObject({ transferId: null })
    const empty = router({ runtime: createRuntimeRouter({ registry, health, events: createNodeEventSink(), transferId: () => null }) }).createCaller(
      createHeadlessContext("test"),
    )
    await expect(empty.runtime.whoami()).resolves.toMatchObject({ transferId: null })
  })
})
