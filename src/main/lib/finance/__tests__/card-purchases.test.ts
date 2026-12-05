/**
 * Credit-card purchases: an expense paid with a card adds to its debt and
 * lowers the available limit; payments reduce it. Re-created from the
 * owner's Сбер card (opening 32 000 ₽ on 24.10, payments 4 000 + 3 000,
 * then Стрижка 4 000, Такси 1 300, Еда 900 → debt +6 200 ₽).
 */
import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../db/migrate"
import { beforeEach, describe, expect, it, vi } from "vitest"
import * as schema from "../../db/schema"

let db: ReturnType<typeof drizzle<typeof schema>>
let sqlite: Database.Database
vi.mock("../../db", async (orig) => ({ ...(await orig<object>()), getDatabase: () => db, getSqlite: () => sqlite, isDatabaseOpen: () => true }))

const { financeRouter } = await import("../../trpc/routers/finance")
const { createHubGoraToolHandler } = await import("../../life/hub-gora-tool")
const { createLiabilitiesToolHandler } = await import("../../life/hub-finance-tool")
const { readDefaultSource } = await import("../default-source")
const caller = () => financeRouter.createCaller({ getWindow: () => null, identity: { kind: "internal", source: "test" } } as never)
const parse = (r: { content: { text: string }[] }) => JSON.parse(r.content[0]!.text)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-26T15:28:31Z") })
  sqlite = new Database(":memory:")
  db = drizzle(sqlite, { schema })
  migrateDatabase(db, REPO_MIGRATIONS_DIR)
})

async function sber() {
  const api = caller()
  const card = await api.liabilities.create({ kind: "credit_card", name: "Сбер", creditLimit: 9_000_000, balance: 3_200_000, balanceDate: "2026-10-24", minPaymentPercent: 5, timeZone: "Europe/Helsinki" })
  await api.liabilities.paymentCreate({ liabilityId: card.id, amount: 400_000, date: "2026-10-25" })
  await api.liabilities.paymentCreate({ liabilityId: card.id, amount: 300_000, date: "2026-10-25" })
  return card.id
}

describe("card purchases", () => {
  it("the owner's three expenses on Сбер: debt 25 000 → 31 200 ₽, available 65 000 → 58 800 ₽", async () => {
    const api = caller()
    const id = await sber()
    expect((await api.liabilities.get({ id })).status).toMatchObject({ remaining: 2_500_000, purchased: 0, card: { available: 6_500_000 } })
    const at = Date.now()
    const ids = []
    for (const [category, amount] of [["Стрижка", 400_000], ["Такси", 130_000], ["Еда", 90_000]] as const) {
      ids.push((await api.transactionsCreate({ type: "expense", amount, category, date: at })).id)
    }
    // Backfill: link them to the card.
    for (const txId of ids) await api.transactionsUpdate({ id: txId, liabilityId: id })
    const after = await api.liabilities.get({ id })
    expect(after.status).toMatchObject({ remaining: 3_120_000, purchased: 620_000, card: { available: 5_880_000 } })
    expect(after.purchases.map((p) => p.category).sort()).toEqual(["Еда", "Стрижка", "Такси"])
    expect(after.purchases[0]).toMatchObject({ date: "2026-10-26" })
    // Delete / restore / edit a purchase → recalculated.
    await api.transactionsDelete({ id: ids[2]! })
    expect((await api.liabilities.get({ id })).status.remaining).toBe(3_030_000)
    await api.transactionsRestore({ id: ids[2]! })
    await api.transactionsUpdate({ id: ids[1]!, amount: 150_000 })
    expect((await api.liabilities.get({ id })).status.remaining).toBe(3_140_000)
    // Moved to an account: no longer a card purchase.
    const acc = await api.accountsCreate({ name: "Наличные", currency: "RUB" })
    await api.transactionsUpdate({ id: ids[1]!, accountId: acc.id })
    expect((await api.liabilities.get({ id })).status.remaining).toBe(2_990_000)
    expect((await api.transactionsList({ liabilityId: id })).length).toBe(2)
  })

  it("a purchase before the opening date is already in the opening balance", async () => {
    const api = caller()
    const id = await sber()
    await api.transactionsCreate({ type: "expense", amount: 100_000, liabilityId: id, date: new Date("2026-10-20T12:00:00Z").getTime() })
    expect((await api.liabilities.get({ id })).status.remaining).toBe(2_500_000)
  })

  it("validation: card xor account, expenses only, credit cards only", async () => {
    const api = caller()
    const id = await sber()
    const acc = await api.accountsCreate({ name: "Алтын", currency: "RUB" })
    const debt = await api.liabilities.create({ kind: "debt", amount: 500_000, personName: "Саша" })
    await expect(api.transactionsCreate({ type: "expense", amount: 1, accountId: acc.id, liabilityId: id, date: Date.now() })).rejects.toThrow("либо счёт, либо кредитную карту")
    await expect(api.transactionsCreate({ type: "income", amount: 1, liabilityId: id, date: Date.now() })).rejects.toThrow("только расход")
    await expect(api.transactionsCreate({ type: "expense", amount: 1, liabilityId: debt.id, date: Date.now() })).rejects.toThrow("только с кредитной карты")
  })

  it("source by name: card, account, «без счёта», unknown", async () => {
    const api = caller()
    const id = await sber()
    const acc = await api.accountsCreate({ name: "Алтын", currency: "RUB" })
    expect(await api.transactionsCreate({ type: "expense", amount: 1000, source: "сбера", date: Date.now() })).toMatchObject({ liabilityId: id, accountId: null })
    expect(await api.transactionsCreate({ type: "expense", amount: 1000, source: "с карты Сбер", date: Date.now() })).toMatchObject({ liabilityId: id })
    expect(await api.transactionsCreate({ type: "expense", amount: 1000, source: "алтын", date: Date.now() })).toMatchObject({ accountId: acc.id, liabilityId: null })
    expect(await api.transactionsCreate({ type: "expense", amount: 1000, source: "none", date: Date.now() })).toMatchObject({ accountId: null, liabilityId: null })
    await expect(api.transactionsCreate({ type: "expense", amount: 1000, source: "тинькофф", date: Date.now() })).rejects.toThrow("Не нашёл")
  })
})

describe("assistant", () => {
  const hubTool = () => createHubGoraToolHandler("hub", { isActiveHub: () => true })

  it("gora finance: no source and none remembered → ask; named → remembered; next time the usual one", async () => {
    const id = await sber()
    const gora = hubTool()
    const first = await gora({ action: "call", section: "finance", operation: "transactionsCreate", input: { type: "expense", amount: 900, category: "Еда", date: Date.now() } })
    expect(first.isError).toBe(true)
    expect(parse(first).error).toContain("с какой карты?")
    const named = parse(await gora({ action: "call", section: "finance", operation: "transactionsCreate", input: { type: "expense", amount: 4000, category: "Стрижка", source: "сбер", date: Date.now() } }))
    expect(named).toMatchObject({ paidWith: { name: "Сбер", kind: "card" }, result: { liabilityId: id, amount: 4000 } })
    expect(readDefaultSource()).toMatchObject({ kind: "card", id })
    const usual = parse(await gora({ action: "call", section: "finance", operation: "transactionsCreate", input: { type: "expense", amount: 1300, category: "Такси", date: Date.now() } }))
    expect(usual).toMatchObject({ paidWith: { name: "Сбер", usual: true }, result: { liabilityId: id } })
    expect((await caller().liabilities.get({ id })).status.remaining).toBe(2_500_000 + 530_000)
  })

  it("liabilities purchase: by card name, amounts in rubles, the card reports its new debt", async () => {
    await sber()
    const tool = createLiabilitiesToolHandler({ deviceContext: { timeZone: "Europe/Helsinki" } as never })
    const out = parse(await tool({ action: "purchase", query: "сбер", amount: 900, category: "Еда" }))
    expect(out).toMatchObject({ status: "recorded", purchase: { category: "Еда" }, card: { name: "Сбер" } })
    expect(out.card.remaining.replace(/\s/g, "")).toContain("25900")
    expect(out.card.available.replace(/\s/g, "")).toContain("64100")
    const again = parse(await tool({ action: "purchase", amount: 100, category: "Кофе" }))
    expect(again.card.remaining.replace(/\s/g, "")).toContain("26000")
  })
})
