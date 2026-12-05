/**
 * Realistic data for the «Вёрстка» view: the `design.get` answer of a small shop with screens in every status, the pictures of
 * a few of them, and a dry-run plan. Used by the tests and by the screenshot scenes, so both look at the same project.
 */
import type { BuildPlanView, PipelineScreenView, ScreenBuildStatus } from "../../../../../../shared/design-pipeline"
import { pipelineCounts } from "../../../../../../shared/design-pipeline"
import type { ShotItem } from "../build-model"

export const S = (slug: string) => `screen:web/${slug}`
const dots = (missing: string[] = []) => (["ready", "loading", "empty", "error", "edge"] as const).map((id) => ({ id, status: missing.includes(id) ? "missing" : "described" }))

export interface FixtureScreen { slug: string; name: string; route: string; status: ScreenBuildStatus; blocking?: number; warnings?: number; shots?: number; task?: { id: string; status: string }; claimedBy?: string; acceptance?: PipelineScreenView["acceptance"]; notes?: PipelineScreenView["notes"] }

export const SHOP_SCREENS: FixtureScreen[] = [
  { slug: "orders.list", name: "Заказы", route: "/orders", status: "accepted", shots: 6 },
  { slug: "orders.new", name: "Новый заказ", route: "/orders/new", status: "built", warnings: 2, shots: 4 },
  { slug: "orders.detail", name: "Карточка заказа", route: "/orders/[id]", status: "drifted", blocking: 2, warnings: 1, shots: 3 },
  { slug: "refund", name: "Возврат", route: "/orders/[id]/refund", status: "in_progress", task: { id: "task-refund", status: "running" } },
  { slug: "customers", name: "Клиенты", route: "/customers", status: "planned" },
  { slug: "settings", name: "Настройки", route: "/settings", status: "built" },
  { slug: "home", name: "Главная", route: "/", status: "accepted", shots: 2 },
  { slug: "login", name: "Вход", route: "/login", status: "built", shots: 2, acceptance: "design-changed" },
]

export const SHOP_FINDINGS = [
  { rule: "code.raw-values", severity: "block", where: S("orders.detail"), message: "Цвет #1a73e8 прописан в коде напрямую", fix: "Возьмите токен color.accent" },
  { rule: "code.unplanned-calls", severity: "block", where: `${S("orders.detail")}@cancel`, message: "Экран вызывает DELETE /api/orders/:id, которого нет в схеме", fix: "Добавьте запрос в схему или уберите вызов" },
  { rule: "lint.placeholder-text", severity: "warn", where: S("orders.detail"), message: "Найден текст-заглушка", fix: "Замените на настоящий текст" },
  { rule: "shots.coverage", severity: "warn", where: S("orders.new"), message: "Нет снимка состояния «ошибка» для телефона", fix: "Приложите снимок" },
  { rule: "lint.accent-overuse", severity: "warn", where: S("orders.new"), message: "Акцентный цвет использован трижды", fix: "Оставьте два места" },
] as const

/** The pictures of a screen: the five states in the windows a screen declares, in both themes for the ready state. */
export function fixtureShots(screen: string, count: number, make: (s: Pick<ShotItem, "state" | "viewport" | "theme">) => string = ({ state, viewport, theme }) => `gora-asset://${screen}-${state}-${viewport}-${theme}`.replace(/[^a-z0-9:/.-]/gi, "-")): ShotItem[] {
  const all: Array<Pick<ShotItem, "state" | "viewport" | "theme">> = [
    { state: "ready", viewport: "desktop", theme: "light" }, { state: "ready", viewport: "desktop", theme: "dark" },
    { state: "ready", viewport: "phone", theme: "light" }, { state: "ready", viewport: "phone", theme: "dark" },
    { state: "empty", viewport: "desktop", theme: "light" }, { state: "error", viewport: "phone", theme: "light" },
    { state: "loading", viewport: "desktop", theme: "light" }, { state: "edge", viewport: "desktop", theme: "dark" },
  ]
  return all.slice(0, count).map((s, i) => ({ id: `shot-${screen.replace(/\W/g, "").slice(-8)}${i}`, ...s, url: make(s), bytes: 48_000, mime: "image/png", at: 1_765_000_000_000 - i * 1000 }))
}

export function shopDesign(screens: FixtureScreen[] = SHOP_SCREENS, over: { ux?: Record<string, unknown>; brand?: Record<string, unknown>; buildable?: number } = {}) {
  const pipelineScreens: PipelineScreenView[] = screens.map((s) => ({
    key: S(s.slug), status: s.status, acceptance: s.acceptance ?? (s.status === "accepted" ? "valid" : "none"),
    ...(s.status === "accepted" ? { acceptedAt: 1_765_000_000_000 } : {}),
    ...(s.task ? { task: s.task } : {}), shots: s.shots ?? 0,
    ...(s.shots ? { thumbnail: `gora-asset://${S(s.slug)}-thumb`.replace(/[^a-z0-9:/.-]/gi, "-") } : {}),
    notes: s.notes ?? [], notesTotal: s.notes?.length ?? 0,
  }))
  return {
    exists: true,
    stages: {
      brand: { stage: "brand", status: "approved", hash: "b", files: 2, changedSinceApproval: false, approvedAt: 1_764_000_000_000, ...over.brand },
      ux: { stage: "ux", status: "approved", hash: "u", files: 8, changedSinceApproval: false, approvedAt: 1_764_100_000_000, ...over.ux },
    },
    counts: {}, blocking: 2, gaps: [], claims: [],
    overview: {
      brand: { present: true, tokens: 12, typeSteps: 5, rules: 4, prohibitions: 3, blocking: 0 }, components: [],
      screens: screens.map((s) => ({ key: S(s.slug), name: s.name, route: s.route, app: "web", states: dots(), actions: { total: 3, bound: 3 }, built: s.status !== "planned", blocking: s.blocking ?? 0, warnings: s.warnings ?? 0, ...(s.claimedBy ? { claimedBy: s.claimedBy } : {}) })),
      journeys: [], findings: [...SHOP_FINDINGS], findingsTotal: { block: 2, warn: 3, hint: 0 }, findingsCap: 50, unbuilt: screens.filter((s) => s.status === "planned" || s.status === "in_progress").length,
    },
    pipeline: { screens: pipelineScreens, counts: pipelineCounts(pipelineScreens.map((p) => p.status)), buildable: over.buildable ?? 1 },
  }
}

export function planFixture(over: Partial<BuildPlanView> = {}): BuildPlanView {
  return {
    ok: true, dryRun: true, warnings: [],
    tasks: [
      { kind: "base", key: "design:base", title: "Основа: токены, оболочка приложения, общие компоненты", scopePaths: ["src/app", "src/components/ui"], dependsOn: [] },
      { kind: "server", key: "design:server:POST /api/orders/:id/refund", title: "Сервер: POST /api/orders/:id/refund", scopePaths: ["src/server/orders"], dependsOn: ["design:base"] },
      { kind: "screen", key: `design:screen:${S("customers")}`, title: "Экран «Клиенты» (/customers)", screen: S("customers"), section: "/customers", scopePaths: ["src/app/customers"], dependsOn: ["design:base"] },
      { kind: "screen", key: `design:screen:${S("refund")}`, title: "Экран «Возврат» (/orders/[id]/refund)", screen: S("refund"), section: "/orders", scopePaths: ["src/app/orders/[id]/refund"], dependsOn: ["design:base", "design:server:POST /api/orders/:id/refund"] },
    ],
    skipped: [
      { screen: S("settings"), code: "not-approved", reason: "The screen is not in the approved UX schema." },
      { screen: S("orders.list"), code: "already-built", reason: "The code of the screen is found: src/app/orders/page.tsx." },
    ],
    deferred: 0, counts: { base: 1, screens: 2, server: 1, skipped: 2 }, ...over,
  }
}
