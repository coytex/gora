/**
 * deviceActions.report: bound to the issuing run, idempotent per call (the phone's outbox retries), A-04 / B-06 server half.
 */
import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../db/migrate"
import * as schema from "../../db/schema"

let sqlite: Database.Database
let db: ReturnType<typeof drizzle<typeof schema>>
vi.mock("../../db", async (orig) => ({ ...(await orig<object>()), getDatabase: () => db, isDatabaseOpen: () => true }))

const { deviceActionsRouter } = await import("../routers/reminders")
const { router } = await import("../index")
const { getDeviceRequestBroker } = await import("../../device/device-requests")
const { deviceActionId } = await import("../../device/device-action-wire")
const app = router({ deviceActions: deviceActionsRouter })
const caller = () => app.createCaller({ identity: { kind: "device", deviceId: "d1" }, getWindow: () => null } as never).deviceActions

beforeEach(() => {
  sqlite = new Database(":memory:")
  db = drizzle(sqlite, { schema })
  migrateDatabase(db, REPO_MIGRATIONS_DIR)
})

describe("deviceActions.report", () => {
  it("wakes the waiting tool once; a retry is a duplicate and changes nothing", async () => {
    const broker = getDeviceRequestBroker()
    const waiting = broker.wait({ runId: "rA", toolCallId: "tA", action: "alarms.set", timeoutMs: 5000 })
    const first = await caller().report({ runId: "rA", toolCallId: "tA", action: "alarms.set", ok: true, result: { set: true } })
    expect(first).toMatchObject({ recorded: true, matched: true, actionId: deviceActionId("rA", "tA") })
    expect((first as { duplicate?: boolean }).duplicate).toBeUndefined()
    await expect(waiting).resolves.toMatchObject({ kind: "report", report: { ok: true } })
    const retry = await caller().report({ runId: "rA", toolCallId: "tA", action: "alarms.set", ok: false, detail: "later" })
    expect(retry).toMatchObject({ recorded: true, duplicate: true, matched: false })
    const row = sqlite.prepare("SELECT ok, detail FROM device_action_reports WHERE run_id = ? AND tool_call_id = ?").get("rA", "tA") as { ok: number; detail: string | null }
    expect(row.ok).toBe(1)
    expect(row.detail).toBeNull()
  })

  it("a retry after a server restart (broker empty) is still a duplicate", async () => {
    await caller().report({ runId: "rB", toolCallId: "tB", ok: true })
    const retry = await caller().report({ runId: "rB", toolCallId: "tB", ok: true })
    expect(retry).toMatchObject({ recorded: true, duplicate: true })
    expect(sqlite.prepare("SELECT count(*) AS n FROM device_action_reports WHERE tool_call_id = 'tB'").get()).toEqual({ n: 1 })
  })

  it("refuses a result for a call another run issued (CONFLICT, data.cause) and records nothing", async () => {
    getDeviceRequestBroker().noteIssued("rC1", "tC")
    const error = await caller().report({ runId: "rC2", toolCallId: "tC", ok: true }).catch((e) => e)
    expect(error.code).toBe("CONFLICT")
    expect(error.message).toMatch(/другой запуск/)
    expect((error.cause as { procedureErrorData?: { cause?: string } }).procedureErrorData?.cause).toBe("DEVICE_ACTION_RUN_MISMATCH")
    expect(sqlite.prepare("SELECT count(*) AS n FROM device_action_reports WHERE tool_call_id = 'tC'").get()).toEqual({ n: 0 })
    await expect(caller().report({ runId: "rC1", toolCallId: "tC", ok: true })).resolves.toMatchObject({ recorded: true })
  })

  it("checks an action id when the phone sends one; old phones omit it", async () => {
    await expect(caller().report({ runId: "rD", toolCallId: "tD", actionId: "da_wrong", ok: true })).rejects.toMatchObject({ code: "BAD_REQUEST" })
    await expect(caller().report({ runId: "rD", toolCallId: "tD", actionId: deviceActionId("rD", "tD"), ok: true })).resolves.toMatchObject({ recorded: true })
    await expect(caller().report({ runId: "rE", toolCallId: "tE", ok: true })).resolves.toMatchObject({ recorded: true })
  })
})
