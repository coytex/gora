/**
 * The golden wire data (`__fixtures__/logic-golden/*.json`) the UI owners build against is generated from the real
 * extractor and merge on the shop fixture, and this test keeps the files in step with the code.
 * Regenerate with `UPDATE_GOLDEN=1 npm test -- logic-golden`.
 */
import { readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { catalogs } from "../../../../shared/i18n/catalogs"
import { createTranslator } from "../../../../shared/i18n"
import type { CodeSnapshot, FlowStep, NotesState, ProcessesState, StructurePlan } from "../../../../shared/structure"
import { extractStructure } from "../extract"
import { mergeStructure } from "../merge"
import { attachLogicSummary, buildFlowView, buildMapModel, buildProcessViews } from "../merge-logic"
import { allSteps, copyFixture } from "./helpers"

const NOW = 1_760_000_000_000
const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "__fixtures__", "logic-golden")
const translate = createTranslator(catalogs)
const t = (key: string, params?: Record<string, string | number>) => translate("ru", key, params)

async function build() {
  const root = copyFixture()
  const result = await extractStructure({ root, now: () => NOW })
  const snapshot: CodeSnapshot = { v: 1, source: "main", root, extractedAt: NOW, durationMs: 0, filesScanned: result.filesScanned, stacks: result.stacks, truncated: false, warnings: [], items: result.items }
  // a small approved plan: two endpoints that exist (they become «Работает») and one that does not yet (planned)
  const planNode = (method: "GET" | "POST", path: string, summary: string) => ({
    key: `endpoint:${method} ${path}`, kind: "endpoint" as const, name: `${method} ${path}`, method, path, summary, rev: 1, createdAt: NOW, updatedAt: NOW,
  })
  const plan: StructurePlan = {
    v: 1, rev: 1, approvedRev: 1, approvedAt: NOW, links: [], updatedAt: NOW,
    nodes: [
      planNode("POST", "/api/v1/orders", "Оформить заказ"), planNode("GET", "/api/v1/orders/{}", "Посмотреть заказ"),
      planNode("POST", "/api/v1/orders/{}/cancel", "Отменить заказ"),
    ],
  }
  const view = mergeStructure({ plan, main: snapshot, overlays: [], reported: null, claims: null, now: NOW })
  const logic = { ...result.logic, source: "main", extractedAt: NOW }
  const post = logic.flows.find((f) => f.key === "endpoint:POST /api/v1/orders")!
  const idOf = (pred: (s: FlowStep) => boolean) => allSteps(post.steps).find(pred)!.id
  const sentences: [string, string][] = [
    [idOf((s) => s.kind === "middleware"), "Проверяем, что покупатель вошёл"],
    [idOf((s) => s.kind === "input"), "Проверяем данные заказа"],
    [idOf((s) => s.kind === "call" && s.fn === "submitOrder"), "Оформляем заказ"],
    [idOf((s) => s.kind === "db" && s.op === "select"), "Смотрим выбранные товары"],
    [idOf((s) => s.kind === "db" && s.tables[0] === "table:orders"), "Создаём заказ"],
    [idOf((s) => s.kind === "db" && s.tables[0] === "table:orderitems"), "Записываем позиции заказа"],
    [idOf((s) => s.kind === "call" && s.fn === "chargeCard"), "Списываем деньги с карты"],
    [idOf((s) => s.kind === "respond"), "Отвечаем: заказ создан или уже был"],
  ]
  const cancelKey = "endpoint:POST /api/v1/orders/{}/cancel"
  const notes: NotesState = {
    v: 1, updatedAt: NOW,
    flows: {
      [post.key]: { notes: Object.fromEntries(sentences.map(([id, text]) => [id, { text, at: NOW }])), extra: [] },
      [cancelKey]: { notes: {}, extra: [
        { id: "x1", after: null, kind: "db", text: "Находим заказ и проверяем, что его ещё не собрали", planned: true },
        { id: "x2", after: "x1", kind: "db", text: "Меняем статус на «отменён»", planned: true },
        { id: "x3", after: "x2", kind: "respond", text: "Отвечаем, что заказ отменён", planned: true },
      ] },
    },
  }
  const processes: ProcessesState = {
    v: 1, updatedAt: NOW,
    processes: [{
      id: "order-checkout", name: "Оформление заказа", summary: "Покупатель оформляет заказ и платит картой", source: "ai", rev: 1, updatedAt: NOW,
      endpoints: [{ ref: "endpoint:POST /api/v1/orders", label: "Оформить заказ" }, { ref: "endpoint:GET /api/v1/orders/{}", label: "Посмотреть заказ" }, { ref: "endpoint:POST /api/v1/orders/{}/cancel", label: "Отменить заказ" }],
    }],
  }
  const keys = ["endpoint:POST /api/v1/orders", "endpoint:GET /api/v1/orders/{}", "endpoint:POST /api/v1/orders/{}/reserve", cancelKey]
  return {
    "flows.json": Object.fromEntries(keys.map((k) => [k, buildFlowView(view, logic, notes, k, NOW)])),
    "processes.json": buildProcessViews({ view, logic, notes, processes, now: NOW, t }),
    "processes-auto.json": buildProcessViews({ view, logic, notes: null, processes: null, now: NOW, t }),
    "map.json": buildMapModel(view, logic),
    "view-summary.json": attachLogicSummary({ ...view, plan: view.plan } as never, logic, notes, processes).logic,
  } as Record<string, unknown>
}

describe("logic golden fixtures", () => {
  it("match what the code produces (UPDATE_GOLDEN=1 rewrites them)", async () => {
    const files = await build()
    for (const [name, value] of Object.entries(files)) {
      const text = `${JSON.stringify(value, null, 2)}\n`
      if (process.env.UPDATE_GOLDEN === "1") writeFileSync(join(dir, name), text)
      else expect(readFileSync(join(dir, name), "utf8"), name).toBe(text)
    }
  })

  it("the processes golden holds a described process, and the auto set the five resources", async () => {
    const files = await build()
    const described = files["processes.json"] as { id: string; source: string; described: boolean; headline: string; hidden: boolean }[]
    expect(described.map((p) => `${p.id}:${p.source}`)).toEqual(["order-checkout:ai", "auto-rest:auto"])
    expect(described[0]).toMatchObject({ described: true, headline: expect.stringMatching(/шаг|внимания/) })
    const auto = files["processes-auto.json"] as { id: string }[]
    expect(auto.map((p) => p.id)).toEqual(expect.arrayContaining(["auto-orders", "auto-products", "auto-auth", "auto-settings", "auto-widgets"]))
  })
})
