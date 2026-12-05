import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { describe, expect, it } from "vitest"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../db/migrate"
import * as schema from "../../db/schema"
import { runDueReminderAgents, type ScheduledTurn } from "../agent-runs"
import { createReminderService } from "../service"

const at = (iso: string) => Date.parse(iso)

describe("scheduled agent runs", () => {
  it("starts a due task once and advances it; missed occurrences run once", async () => {
    const db = drizzle(new Database(":memory:"), { schema })
    migrateDatabase(db, REPO_MIGRATIONS_DIR)
    let clock = at("2026-10-23T06:00:00Z")
    const service = createReminderService(() => db as never, () => clock)
    const starts: ScheduledTurn[] = []
    const tick = () => runDueReminderAgents({
      database: () => db as never, now: () => clock,
      startTurn: async (turn) => { starts.push(turn); return "started" },
    })

    // Not due yet; a plain reminder (no agent prompt) is never started.
    const once = service.create({ title: "Проверка", dueAt: clock + 2 * 3_600_000, agentPrompt: "Проверь деплой" })
    const plain = service.create({ title: "Позвонить маме", dueAt: clock - 60_000 })
    expect(await tick()).toBe(0)

    // Due: one start with its prompt, the one-off is done and does not run again.
    clock += 2 * 3_600_000
    expect(await tick()).toBe(1)
    expect(starts).toEqual([{ reminderId: once.id, dueAt: once.dueAt.getTime(), title: "Проверка", prompt: "Проверь деплой" }])
    expect(service.get(once.id)).toMatchObject({ status: "done", agentRunDueAt: once.dueAt })
    expect(await tick()).toBe(0)
    expect(service.get(plain.id)).toMatchObject({ status: "open", dueAt: plain.dueAt })

    // Daily 08:00 Moscow, the 22nd and the 23rd missed: one start, next due tomorrow.
    const daily = service.create({ title: "Сводка дня", dueAt: at("2026-10-22T05:00:00Z"), timeZone: "Europe/Moscow", recurrence: "daily", agentPrompt: "Сделай сводку дня" })
    expect(await tick()).toBe(1)
    expect(starts.at(-1)).toMatchObject({ reminderId: daily.id, dueAt: at("2026-10-22T05:00:00Z") })
    expect(service.get(daily.id)).toMatchObject({ status: "open", occurrence: 2, dueAt: new Date(at("2026-10-24T05:00:00Z")) })
    // «Готово» on the notification of the occurrence that ran does not skip the next one.
    expect(service.complete(daily.id).dueAt).toEqual(new Date(at("2026-10-24T05:00:00Z")))
    expect(await tick()).toBe(0)
    expect(starts).toHaveLength(2)

    // A one-off that cannot start: «Готово» while its run is starting keeps it, later it cancels it.
    const stuck = service.create({ title: "Проверка 2", dueAt: clock, agentPrompt: "Проверь снова" })
    const failing = () => runDueReminderAgents({ database: () => db as never, now: () => clock, startTurn: async () => { throw new Error("provider unavailable") } })
    expect(await failing()).toBe(0)
    expect(service.complete(stuck.id).status).toBe("open")
    clock += 15 * 60_000
    expect(service.complete(stuck.id).status).toBe("done")
    expect(await tick()).toBe(0)
    expect(starts).toHaveLength(2)
  })
})
