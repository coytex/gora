import { describe, expect, it } from "vitest"
import type { DesignFinding } from "../../../../../shared/design-findings"
import { fixtureShots, planFixture, S, shopDesign, SHOP_FINDINGS } from "./__tests__/build-fixtures"
import {
  acceptButton, buildMissingButton, buildRows, checksSummary, choiceOf, filterOptions, groupByStatus, groupShots, neighbourShot, planView, resolveShot,
  shortScreenName, stripShots, viewerOptions, visibleRows, walkOrder, type BuildRow, type ShotItem,
} from "./build-model"

const design = shopDesign()
const rows = buildRows(design.overview.screens as never, design.pipeline as never)
const row = (slug: string) => rows.find((r) => r.key === S(slug)) as BuildRow

describe("rows and status grouping", () => {
  it("joins the overview with the pipeline: status, task, shots, notes", () => {
    expect(rows).toHaveLength(8)
    expect(row("orders.list")).toMatchObject({ name: "Заказы", status: "accepted", shots: 6, acceptance: "valid" })
    expect(row("refund").task).toEqual({ id: "task-refund", status: "running" })
    expect(row("orders.detail")).toMatchObject({ status: "drifted", blocking: 2, warnings: 1 })
    expect(row("customers").status).toBe("planned")
  })

  it("a screen the pipeline does not know yet reads planned without code and built with it", () => {
    const out = buildRows([
      { key: "screen:web/a", name: "A", route: "/a", app: "web", states: [], actions: { total: 0, bound: 0 }, built: true, blocking: 0, warnings: 0 },
      { key: "screen:web/b", name: "B", route: "/b", app: "web", states: [], actions: { total: 0, bound: 0 }, built: false, blocking: 0, warnings: 0 },
    ], undefined)
    expect(out.map((r) => r.status)).toEqual(["built", "planned"])
    expect(buildRows([], design.pipeline as never)).toEqual([])
  })

  it("groups the rows by status in their own order and lists only the statuses that have screens", () => {
    const grouped = groupByStatus(rows)
    expect(grouped.accepted.map((r) => r.name)).toEqual(["Заказы", "Главная"])
    expect(grouped.built.map((r) => r.name)).toEqual(["Новый заказ", "Настройки", "Вход"])
    expect(grouped.in_progress).toHaveLength(1)
    expect(filterOptions(rows)).toEqual([
      { id: "all", count: 8 }, { id: "planned", count: 1 }, { id: "in_progress", count: 1 }, { id: "built", count: 3 }, { id: "drifted", count: 1 }, { id: "accepted", count: 2 },
    ])
    expect(filterOptions(rows.filter((r) => r.status === "built")).map((o) => o.id)).toEqual(["all", "built"])
    expect(filterOptions([])).toEqual([{ id: "all", count: 0 }])
  })

  it("filters the grid by status without reordering", () => {
    expect(visibleRows(rows, "all")).toHaveLength(8)
    expect(visibleRows(rows, "drifted").map((r) => r.name)).toEqual(["Карточка заказа"])
    expect(visibleRows(rows, "planned").map((r) => r.key)).toEqual([S("customers")])
  })

  it("the pipeline's counts say how many screens are accepted of all (what the stage bar shows)", () => {
    expect(design.pipeline.counts).toMatchObject({ accepted: 2, total: 8, planned: 1, in_progress: 1, built: 3, drifted: 1 })
  })
})

describe("grouping the pictures", () => {
  const shots = fixtureShots("s", 8)
  it("groups by window (phone, tablet, laptop) then theme then state, leaving out what is empty", () => {
    const groups = groupShots(shots)
    expect(groups.map((g) => [g.viewport, g.count])).toEqual([["phone", 3], ["desktop", 5]])
    const desktop = groups[1]!
    expect(desktop.themes.map((t) => t.theme)).toEqual(["light", "dark"])
    // the ready state first, then the rest in the order of the five states
    expect(desktop.themes[0]!.shots.map((s) => s.state)).toEqual(["ready", "loading", "empty"])
    expect(groups[0]!.themes[1]!.shots.map((s) => s.state)).toEqual(["ready"])
    expect(groupShots([])).toEqual([])
  })

  it("puts a custom state after the five", () => {
    const custom: ShotItem = { ...shots[0]!, id: "shot-custom1", state: "offline" }
    expect(groupShots([custom, shots[4]!, shots[0]!])[0]!.themes[0]!.shots.map((s) => s.state)).toEqual(["ready", "empty", "offline"])
  })

  it("resolves a choice to the nearest picture instead of an empty frame", () => {
    expect(resolveShot(shots, { viewport: "phone", theme: "dark", state: "ready" })?.id).toBe(shots[3]!.id)
    // no dark phone error: the same window and state is wanted first, then the other theme
    expect(resolveShot(shots, { viewport: "phone", theme: "dark", state: "error" })).toMatchObject({ viewport: "phone", state: "error" })
    // no tablet at all: the laptop picture of the same state
    expect(resolveShot(shots, { viewport: "tablet", theme: "light", state: "empty" })).toMatchObject({ state: "empty", viewport: "desktop" })
    expect(resolveShot([], { viewport: "phone", theme: "light", state: "ready" })).toBeNull()
    // what was just pressed outweighs the rest: «dark» shows a dark picture even if the state has none in the dark
    expect(resolveShot(shots, { viewport: "desktop", theme: "dark", state: "empty" })).toMatchObject({ state: "empty", theme: "light" })
    expect(resolveShot(shots, { viewport: "desktop", theme: "dark", state: "empty" }, "theme")).toMatchObject({ theme: "dark", viewport: "desktop" })
    expect(resolveShot(shots, { viewport: "phone", theme: "dark", state: "edge" }, "viewport")).toMatchObject({ viewport: "phone" })
  })

  it("offers in the viewer only what the screen has for the window and theme", () => {
    const options = viewerOptions(shots, { viewport: "desktop", theme: "dark", state: "ready" })
    expect(options.viewports).toEqual(["phone", "desktop"])
    expect(options.themes).toEqual(["light", "dark"])
    expect(options.states).toEqual(["ready", "edge"])
    expect(viewerOptions(shots, { viewport: "phone", theme: "light", state: "ready" }).states).toEqual(["ready", "error"])
  })

  it("walks the pictures in window, theme, state order and wraps around", () => {
    const order = walkOrder(shots)
    expect(order).toHaveLength(8)
    expect(order[0]!.viewport).toBe("phone")
    const first = order[0]!
    const last = order[order.length - 1]!
    expect(neighbourShot(shots, first.id, -1)?.id).toBe(last.id)
    expect(neighbourShot(shots, last.id, 1)?.id).toBe(first.id)
    expect(neighbourShot(shots, first.id, 1)?.id).toBe(order[1]!.id)
    expect(neighbourShot(shots.slice(0, 1), shots[0]!.id, 1)).toBeNull()
    expect(choiceOf(first)).toEqual({ viewport: first.viewport, theme: first.theme, state: first.state })
  })

  it("the card's strip shows a thumbnail per state of one window and theme, and how many more", () => {
    const desktop = groupShots(shots).find((g) => g.viewport === "desktop")
    expect(stripShots(desktop, "light", 2)).toMatchObject({ more: 1, theme: "light" })
    expect(stripShots(desktop, "light", 2).shown.map((s) => s.state)).toEqual(["ready", "loading"])
    // a theme the window does not have falls to the one it has
    const phone = groupShots(shots.filter((s) => s.theme === "light")).find((g) => g.viewport === "phone")
    expect(stripShots(phone, "dark", 5).theme).toBe("light")
    expect(stripShots(undefined, "light", 5)).toEqual({ shown: [], more: 0, theme: "light" })
  })
})

describe("the summary of the checks", () => {
  const findings = SHOP_FINDINGS as unknown as DesignFinding[]
  it("counts a screen's own findings and names the failing rules, blocking first", () => {
    const s = checksSummary(row("orders.detail"), findings)
    expect(s).toMatchObject({ blocking: 2, warn: 1, partial: false })
    expect(s.rules).toEqual([
      { rule: "code.raw-values", severity: "block", count: 1 }, { rule: "code.unplanned-calls", severity: "block", count: 1 }, { rule: "lint.placeholder-text", severity: "warn", count: 1 },
    ])
  })

  it("takes the findings of an action as the screen's", () => {
    expect(checksSummary(row("orders.detail"), findings).rules.some((r) => r.rule === "code.unplanned-calls")).toBe(true)
    expect(checksSummary(row("orders.new"), findings).rules.map((r) => r.rule)).toEqual(["lint.accent-overuse", "shots.coverage"])
  })

  it("a clean screen has no rules; a hint is not listed", () => {
    expect(checksSummary(row("settings"), findings)).toEqual({ blocking: 0, warn: 0, rules: [], partial: false })
    const hint: DesignFinding = { rule: "lint.img-alt", severity: "hint" as never, where: S("settings"), message: "m", fix: "f" }
    expect(checksSummary(row("settings"), [hint]).rules).toEqual([])
  })

  it("says the listing is cut when the overview kept fewer findings than the row counts", () => {
    const cut = checksSummary({ ...row("orders.detail"), blocking: 5 }, findings, { block: 9, warn: 9, hint: 0 }, 5)
    expect(cut.partial).toBe(true)
    expect(checksSummary(row("orders.detail"), findings, { block: 2, warn: 3, hint: 0 }, 50).partial).toBe(false)
  })
})

describe("the buttons", () => {
  it("accept is on for the owner of a built screen only", () => {
    expect(acceptButton({ owner: true, status: "built", shots: 3 })).toEqual({ action: "accept", enabled: true, needsAck: false })
    expect(acceptButton({ owner: false, status: "built", shots: 3 })).toMatchObject({ action: "accept", enabled: false, reason: "not-owner" })
  })

  it("an accepted screen offers to withdraw the acceptance", () => {
    expect(acceptButton({ owner: true, status: "accepted", shots: 2 })).toMatchObject({ action: "unaccept", enabled: true })
    expect(acceptButton({ owner: false, status: "accepted", shots: 2 })).toMatchObject({ action: "unaccept", enabled: false, reason: "not-owner" })
  })

  it("no other status can be accepted, and each says why", () => {
    expect(acceptButton({ owner: true, status: "planned", shots: 0 })).toMatchObject({ enabled: false, reason: "planned" })
    expect(acceptButton({ owner: true, status: "in_progress", shots: 0 })).toMatchObject({ enabled: false, reason: "in-progress" })
    expect(acceptButton({ owner: true, status: "drifted", shots: 2 })).toMatchObject({ enabled: false, reason: "drifted" })
  })

  it("a screen with no picture needs the owner to say so", () => {
    expect(acceptButton({ owner: true, status: "built", shots: 0 })).toMatchObject({ enabled: true, needsAck: true })
  })

  it("«Собрать недостающее» is the owner's; it is open even with nothing to build (the dialog says so)", () => {
    expect(buildMissingButton({ owner: true, buildable: 3, busy: false })).toEqual({ enabled: true })
    expect(buildMissingButton({ owner: false, buildable: 3, busy: false })).toEqual({ enabled: false, reason: "not-owner" })
    expect(buildMissingButton({ owner: true, buildable: 3, busy: true })).toEqual({ enabled: false, reason: "busy" })
    expect(buildMissingButton({ owner: true, buildable: 0, busy: false })).toEqual({ enabled: true, reason: "nothing" })
  })
})

describe("the dry-run plan", () => {
  it("lists the tasks in build order with the titles of what each waits for", () => {
    const plan = planView(planFixture())
    expect(plan.tasks.map((t) => t.kind)).toEqual(["base", "server", "screen", "screen"])
    expect(plan.tasks[3]!.waitsFor).toEqual(["Основа: токены, оболочка приложения, общие компоненты", "Сервер: POST /api/orders/:id/refund"])
    expect(plan.tasks[0]!.waitsFor).toEqual([])
    expect(plan.canCreate).toBe(true)
  })

  it("groups what is left out by the server's reason", () => {
    const plan = planView(planFixture())
    expect(plan.skippedByCode.map((g) => [g.code, g.items.length])).toEqual([["not-approved", 1], ["already-built", 1]])
    expect(plan.counts).toEqual({ base: 1, screens: 2, server: 1, skipped: 2 })
  })

  it("a blocked plan cannot be created and keeps the reason", () => {
    const plan = planView(planFixture({ blocked: { code: "brand-not-approved", message: "The brand is not approved." }, tasks: [] }))
    expect(plan.canCreate).toBe(false)
    expect(plan.blocked?.code).toBe("brand-not-approved")
  })

  it("a plan with no task cannot be created either; a key not in the plan reads as itself", () => {
    expect(planView(planFixture({ tasks: [], skipped: [] })).canCreate).toBe(false)
    const out = planView(planFixture({ tasks: [{ kind: "screen", key: "k", title: "T", scopePaths: [], dependsOn: ["gone"] }] }))
    expect(out.tasks[0]!.waitsFor).toEqual(["gone"])
  })

  it("carries what creation answered: ids, existing tasks and errors", () => {
    const out = planView(planFixture({ dryRun: false, tasks: [{ kind: "base", key: "b", title: "B", scopePaths: [], dependsOn: [], taskId: "t1", created: true }, { kind: "screen", key: "s", title: "S", scopePaths: [], dependsOn: ["b"], taskId: "t0", created: false }, { kind: "screen", key: "e", title: "E", scopePaths: [], dependsOn: [], error: "boom" }] }))
    expect(out.tasks.map((t) => [t.taskId, t.created, t.error])).toEqual([["t1", true, undefined], ["t0", false, undefined], [undefined, undefined, "boom"]])
  })

  it("names a screen from its key", () => {
    expect(shortScreenName("screen:web/orders.list")).toBe("orders.list")
    expect(shortScreenName("screen:orders")).toBe("orders")
  })
})
