/**
 * A credit card's «баланс» in the bank app is the available limit, not own
 * money. Re-created from the owner's Т-Банк card on 01.11.2026: limit
 * 134 000 ₽, 50 000 ₽ available after 6 000 (еда) + 4 000 (такси) → the debt
 * is 84 000 ₽ and net worth goes down by it, not up by 50 000 ₽.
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
const { createLiabilitiesToolHandler } = await import("../../life/hub-finance-tool")
const { getFinanceService } = await import("../accounts")
const caller = () => financeRouter.createCaller({ getWindow: () => null, identity: { kind: "internal", source: "test" } } as never)
const parse = (r: { content: { text: string }[] }) => JSON.parse(r.content[0]!.text)
const rubles = (text: string) => Number(text.replace(/[^\d]/g, ""))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-01T13:00:00Z") })
  sqlite = new Database(":memory:")
  db = drizzle(sqlite, { schema })
  migrateDatabase(db, REPO_MIGRATIONS_DIR)
})

const tool = () => createLiabilitiesToolHandler({ deviceContext: { timeZone: "Europe/Moscow" } as never })
// The card was created with a Latin «T»; the owner says «т-банк».
const tbank = async () => (await caller().liabilities.create({ kind: "credit_card", name: "T-Банк Платинум", creditLimit: 13_400_000, balance: 0, balanceDate: "2026-10-30", timeZone: "Europe/Moscow" })).id

describe("credit card «доступно»", () => {
  it("50 000 available of 134 000 is a debt of 84 000, purchases recorded today are not counted twice", async () => {
    const id = await tbank()
    const t = tool()
    expect(parse(await t({ action: "purchase", query: "т-банк", amount: 6000, category: "Еда" })).status).toBe("recorded")
    expect(parse(await t({ action: "purchase", query: "т-банке", amount: 4000, category: "Такси" })).status).toBe("recorded")
    const out = parse(await t({ action: "update", query: "т-банк", kind: "credit_card", available: 50_000 }))
    expect(out.liability).toMatchObject({ id, name: "T-Банк Платинум" })
    expect(rubles(out.liability.remaining)).toBe(84_000)
    expect(rubles(out.liability.available)).toBe(50_000)
    expect(rubles(out.liability.limit)).toBe(134_000)
    // A later purchase still adds to the debt.
    parse(await t({ action: "purchase", query: "т-банк", amount: 1000, category: "Кофе" }))
    const card = await caller().liabilities.get({ id })
    expect(card.status).toMatchObject({ remaining: 8_500_000, card: { available: 4_900_000 } })
    // Net worth counts the card as debt; nothing became an asset.
    const totals = parse(await t({ action: "overview" })).totals[0]
    expect(rubles(totals.accounts)).toBe(0)
    expect(totals.netWorth.replace(/\s/g, "")).toMatch(/^[-−]85000/)
  })

  it("saving the card form with its current debt keeps the debt as it is", async () => {
    const id = await tbank()
    const api = caller()
    await api.liabilities.paymentCreate({ liabilityId: id, amount: 6_000_000, date: "2026-11-01" })
    await api.transactionsCreate({ type: "expense", amount: 1_000_000, liabilityId: id, date: Date.now() })
    await api.liabilities.update({ id, balance: 8_400_000 })
    const before = (await api.liabilities.get({ id })).status.remaining
    expect(before).toBe(8_400_000)
    await api.liabilities.update({ id, name: "Т-Банк", balance: before })
    expect((await api.liabilities.get({ id })).status.remaining).toBe(8_400_000)
  })

  it("only for a credit card with a limit, never above the limit, never together with balance", async () => {
    const id = await tbank()
    const t = tool()
    expect(parse(await t({ action: "update", id, available: 200_000 })).error).toContain("больше лимита")
    expect(parse(await t({ action: "update", id, available: 1000, balance: 1000 })).error).toContain("либо долг")
    const debt = parse(await t({ action: "create", kind: "debt", amount: 5000, personName: "Саша" })).liability.id
    expect(parse(await t({ action: "update", id: debt, available: 1000 })).error).toContain("только у кредитной карты")
    expect(parse(await t({ action: "create", kind: "credit_card", name: "Сбер", creditLimit: 90_000, available: 90_000 })).liability).toMatchObject({ remaining: expect.stringMatching(/^0/) })
  })

  it("a Latin look-alike in the card name still matches the owner's spelling as a payment source", async () => {
    const id = await tbank()
    expect(getFinanceService().resolveSource("т-банк")).toMatchObject({ kind: "card", id })
    await caller().accountsCreate({ name: "KuCoin", currency: "USD" })
    expect(getFinanceService().resolveSource("kucoin")).toMatchObject({ kind: "account", name: "KuCoin" })
  })
})
