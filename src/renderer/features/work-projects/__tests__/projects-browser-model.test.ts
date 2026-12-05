import { describe, expect, it } from "vitest"
import { browserSections, gridCursorMove, searchProjects, splitAroundMatch } from "../work-projects-model"
import { NOW, makeProjects, type FixtureProject } from "./fixtures"

const day = 60 * 24
const INPUT: FixtureProject[] = [
  { id: "p1", name: "Zeta", chats: [{ id: "z1", name: "Тарифы", minutes: day * 10 }] },
  { id: "p2", name: "Alpha", chats: [{ id: "a1", name: "Старый чат", minutes: day * 20 }] },
  { id: "p3", name: "Mid", chats: [{ id: "m1", name: "Свежий", minutes: 60 * 5 }] },
  { id: "p4", name: "Waiter", chats: [{ id: "w1", name: "Вопрос про цены", minutes: day * 9, state: "wait" }] },
  { id: "p5", name: "Pinned", chats: [{ id: "n1", name: "Закреплённый чат", minutes: day * 30 }] },
  { id: "p6", name: "Secret", chats: [{ id: "s1", name: "Тайный отчёт", minutes: 30 }], visibility: "private" },
  { id: "p7", name: "Old", chats: [{ id: "o1", name: "Архивный", minutes: day * 40 }] },
  { id: "p8", name: "Runner", chats: [{ id: "r1", name: "Сборка", minutes: day * 8, state: "work" }] },
]
const all = makeProjects(INPUT)
const names = (list: { project: { name: string } }[]) => list.map((wp) => wp.project.name)

describe("browserSections", () => {
  const sections = browserSections(all, { pinnedIds: ["p5"], archivedIds: new Set(["p7"]), now: NOW })

  it("splits pinned, recent (48 h or not idle), the rest, private and archived", () => {
    expect(names(sections.pinned)).toEqual(["Pinned"])
    expect(names(sections.recent)).toEqual(["Waiter", "Runner", "Mid"])
    expect(names(sections.rest)).toEqual(["Zeta", "Alpha"])
    expect(names(sections.private)).toEqual(["Secret"])
    expect(names(sections.archived)).toEqual(["Old"])
  })

  it("keeps pin order and puts a pinned project in no other section", () => {
    const two = browserSections(all, { pinnedIds: ["p3", "p5"], now: NOW })
    expect(names(two.pinned)).toEqual(["Mid", "Pinned"])
    expect(names([...two.recent, ...two.rest])).not.toContain("Mid")
  })

  it("sorts the rest by activity by default and by name on request", () => {
    expect(names(sections.rest)).toEqual(["Zeta", "Alpha"])
    expect(names(browserSections(all, { pinnedIds: ["p5"], archivedIds: new Set(["p7"]), sort: "name", now: NOW }).rest)).toEqual(["Alpha", "Zeta"])
  })

  it("narrows every section by the state filter", () => {
    const waiting = browserSections(all, { filter: "wait", now: NOW })
    expect(names([...waiting.pinned, ...waiting.recent, ...waiting.rest, ...waiting.private])).toEqual(["Waiter"])
    const working = browserSections(all, { filter: "work", now: NOW })
    expect(names(working.recent)).toEqual(["Runner"])
  })
})

describe("searchProjects", () => {
  it("is empty for a blank query", () => {
    expect(searchProjects(all, "   ")).toEqual([])
  })

  it("puts name matches first, then chat hits by activity, and finds private projects", () => {
    const hits = searchProjects(all, "ар")
    // only chat names match «ар» («Тарифы», «Старый чат», «Архивный»): newest activity first, none by name
    expect(hits.map((hit) => hit.wp.project.name)).toEqual(["Zeta", "Alpha", "Old"])
    expect(hits[1]).toMatchObject({ nameMatch: false, hit: "Старый чат" })
    expect(searchProjects(all, "sec")[0]).toMatchObject({ nameMatch: true, hit: null })
    expect(searchProjects(all, "тайный").map((hit) => hit.wp.project.name)).toEqual(["Secret"])
  })

  it("lists a name match before a chat match even when the chat is fresher", () => {
    const hits = searchProjects(all, "mid")
    expect(hits.map((hit) => hit.wp.project.name)).toEqual(["Mid"])
    const mixed = searchProjects(makeProjects([
      { id: "a", name: "Docs", chats: [{ id: "a1", name: "alpha plan", minutes: 1 }] },
      { id: "b", name: "Alphabet", chats: [{ id: "b1", name: "x", minutes: day * 50 }] },
    ]), "alpha")
    expect(mixed.map((hit) => [hit.wp.project.name, hit.nameMatch])).toEqual([["Alphabet", true], ["Docs", false]])
  })

  it("never lists the main chat as a hit", () => {
    expect(searchProjects(all, "главный")).toEqual([])
  })
})

describe("splitAroundMatch", () => {
  it("cuts the first match, case-insensitively", () => {
    expect(splitAroundMatch("Gora Mobile", "mob")).toEqual(["Gora ", "Mob", "ile"])
    expect(splitAroundMatch("Gora", "zz")).toEqual(["Gora", "", ""])
    expect(splitAroundMatch("Gora", " ")).toEqual(["Gora", "", ""])
  })
})

describe("gridCursorMove", () => {
  it("moves by one with left/right and by a row with up/down", () => {
    expect(gridCursorMove("ArrowRight", 0, 10, 4)).toBe(1)
    expect(gridCursorMove("ArrowLeft", 0, 10, 4)).toBeNull()
    expect(gridCursorMove("ArrowDown", 1, 10, 4)).toBe(5)
    expect(gridCursorMove("ArrowUp", 5, 10, 4)).toBe(1)
    expect(gridCursorMove("ArrowUp", 2, 10, 4)).toBeNull()
  })

  it("down from a column that has no tile below lands on the last tile; Home and End jump", () => {
    expect(gridCursorMove("ArrowDown", 3, 10, 4)).toBe(7)
    expect(gridCursorMove("ArrowDown", 7, 10, 4)).toBe(9)
    expect(gridCursorMove("ArrowDown", 9, 10, 4)).toBeNull()
    expect(gridCursorMove("ArrowRight", 9, 10, 4)).toBeNull()
    expect(gridCursorMove("Home", 5, 10, 4)).toBe(0)
    expect(gridCursorMove("End", 5, 10, 4)).toBe(9)
    expect(gridCursorMove("a", 5, 10, 4)).toBeNull()
    expect(gridCursorMove("End", 0, 0, 4)).toBeNull()
  })
})
