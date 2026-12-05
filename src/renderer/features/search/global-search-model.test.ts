import { describe, expect, it } from "vitest"
import { GROUP_LIMIT, RECENT_LIMIT, flatResults, matchRanges, normalize, rankTitle, searchAll, stepIndex, tierOf, type SearchGroupId, type SearchSources } from "./global-search-model"

const icon = (id: string) => ({ id })
const none: SearchSources = { sections: [], projects: [], chats: [], people: [], pages: [], settings: [] }
const sources = (patch: Partial<SearchSources>): SearchSources => ({ ...none, ...patch })
const titles = (src: SearchSources, query: string, group: SearchGroupId) => searchAll(src, query).find((entry) => entry.id === group)?.items.map((item) => item.title) ?? []

describe("matching", () => {
  it("ignores case and treats ё as е", () => {
    expect(normalize("ЁЛКА Алёна")).toBe("елка алена")
    expect(rankTitle("Алёна Петрова", "алена")).toBe(0)
    expect(rankTitle("Ёлка", "ЕЛ")).toBe(0)
    expect(rankTitle("Все е", "ёё")).toBe(-1)
  })

  it("ranks a prefix above a word start above a substring", () => {
    expect(tierOf("catalog", "cat")).toBe(0)
    expect(tierOf("my catalog", "cat")).toBe(1)
    expect(tierOf("tomcat", "cat")).toBe(2)
    expect(tierOf("orders", "cat")).toBe(-1)
    const projects = [
      { id: "1", name: "Scatter", project: icon("1"), activity: 9 },
      { id: "2", name: "My Catalog", project: icon("2"), activity: 5 },
      { id: "3", name: "Catalog", project: icon("3"), activity: 1 },
    ]
    expect(titles(sources({ projects }), "cat", "projects")).toEqual(["Catalog", "My Catalog", "Scatter"])
  })

  it("breaks ties by the latest activity, then by the source order", () => {
    const chats = [
      { id: "a", name: "Цены A", projectName: "P", activity: 1 },
      { id: "b", name: "Цены B", projectName: "P", activity: 5 },
      { id: "c", name: "Цены C", projectName: "P", activity: 5 },
    ]
    expect(titles(sources({ chats }), "цены", "chats")).toEqual(["Цены B", "Цены C", "Цены A"])
  })

  it("takes several words as a phrase, or as words that all match", () => {
    expect(rankTitle("Цены оптом от 10 коробок", "цены оптом")).toBe(0)
    expect(rankTitle("Форма заявки для магазинов", "магазинов форма")).toBe(1)
    expect(rankTitle("Форма заявки", "форма нет")).toBe(-1)
    expect(rankTitle("anything", "   ")).toBe(-1)
  })

  it("tells where it matched, for the emphasis", () => {
    expect(matchRanges("Catalog", "cat")).toEqual([[0, 3]])
    expect(matchRanges("My Catalog", "cat")).toEqual([[3, 6]])
    expect(matchRanges("Форма заявки для магазинов", "магазинов форма")).toEqual([[0, 5], [17, 26]])
    expect(matchRanges("Алёна", "алена")).toEqual([[0, 5]])
    expect(matchRanges("Catalog", "")).toEqual([])
  })
})

describe("searchAll", () => {
  const all: SearchSources = {
    sections: [{ id: "people", title: "Люди" }, { id: "board", title: "Доска задач" }, { id: "settings", title: "Настройки" }],
    projects: [{ id: "p1", name: "Catalog", project: icon("p1"), activity: 3 }, { id: "p2", name: "Contour", project: icon("p2"), activity: 9 }],
    chats: [{ id: "c1", name: "Цены оптом", projectName: "Catalog", activity: 7 }, { id: "c2", name: "Тарифы", projectName: "Contour", activity: 2 }],
    people: [{ id: "pe1", name: "Алёна Петрова", relation: "Друг" }, { id: "pe2", name: "Борис", relation: "Коллега" }],
    pages: [{ id: "g1", spaceId: "s1", title: "План на неделю", context: "Пространство «Работа»", activity: 4 }],
    settings: [
      { group: "general", section: "appearance", title: "Внешний вид", context: "Настройки", keywords: "тема светлая тёмная" },
      { group: "general", section: "appearance", anchor: "theme", title: "Цвет интерфейса", context: "Настройки · Внешний вид", keywords: "тема" },
    ],
  }

  const everywhere: SearchSources = {
    sections: [{ id: "files", title: "Тест файлов" }],
    projects: [{ id: "p1", name: "Тест проекта", project: icon("p1"), activity: 1 }],
    chats: [{ id: "c1", name: "Тест чата", projectName: "P", activity: 1 }],
    people: [{ id: "pe1", name: "Тестов Иван", relation: "Друг" }],
    pages: [{ id: "g1", spaceId: "s1", title: "Тест страницы", context: "", activity: 1 }],
    settings: [{ group: "ai", section: "models", title: "Тест модели", context: "Настройки", keywords: "" }],
  }

  it("groups the results in the order sections, projects, chats, people, pages, settings and drops empty groups", () => {
    const groups = searchAll(everywhere, "тест")
    expect(groups.map((group) => group.id)).toEqual(["sections", "projects", "chats", "people", "pages", "settings"])
    expect(flatResults(groups).map((item) => item.ref.kind)).toEqual(["section", "project", "chat", "person", "page", "setting"])
    expect(searchAll(all, "contour").map((group) => group.id)).toEqual(["projects"])
    expect(searchAll(all, "ъъъ")).toEqual([])
  })

  it("finds a person by the name with ё/е and by the relation, a chat with its project as context", () => {
    expect(titles(all, "алена", "people")).toEqual(["Алёна Петрова"])
    expect(titles(all, "коллег", "people")).toEqual(["Борис"])
    const chat = searchAll(all, "цены").find((group) => group.id === "chats")!.items[0]!
    expect(chat).toMatchObject({ title: "Цены оптом", context: "Catalog", ref: { kind: "chat", id: "c1" } })
  })

  it("finds a page by its title and a setting by its title, then by its keywords", () => {
    expect(searchAll(all, "план").find((group) => group.id === "pages")!.items[0]).toMatchObject({ context: "Пространство «Работа»", ref: { kind: "page", id: "g1", spaceId: "s1" } })
    expect(titles(all, "цвет", "settings")).toEqual(["Цвет интерфейса"])
    // «тема» is in no title: both settings come in by their keywords
    expect(titles(all, "тема", "settings")).toEqual(["Внешний вид", "Цвет интерфейса"])
    expect(searchAll(all, "цвет").find((group) => group.id === "settings")!.items[0]!.ref).toEqual({ kind: "setting", group: "general", section: "appearance", anchor: "theme" })
  })

  it("shows at most six per group and counts the rest, until the group is expanded", () => {
    const chats = Array.from({ length: 9 }, (_, i) => ({ id: `c${i}`, name: `Чат ${i}`, projectName: "P", activity: i }))
    const src = sources({ chats })
    const group = searchAll(src, "чат").find((entry) => entry.id === "chats")!
    expect(group.items).toHaveLength(GROUP_LIMIT)
    expect(group.total).toBe(9)
    expect(group.items[0]!.title).toBe("Чат 8")
    const open = searchAll(src, "чат", new Set<SearchGroupId>(["chats"])).find((entry) => entry.id === "chats")!
    expect(open.items).toHaveLength(9)
    expect(open.total).toBe(9)
  })

  it("an empty query gives the recent chats, the recent projects and the sections, the latest first", () => {
    const chats = Array.from({ length: 8 }, (_, i) => ({ id: `c${i}`, name: `Чат ${i}`, projectName: "P", activity: i }))
    const groups = searchAll({ ...all, chats }, "   ")
    expect(groups.map((group) => group.id)).toEqual(["recentChats", "recentProjects", "sections"])
    const recentChats = groups.find((group) => group.id === "recentChats")!
    expect(recentChats.items.map((item) => item.title)).toEqual(["Чат 7", "Чат 6", "Чат 5", "Чат 4", "Чат 3"])
    expect(recentChats.items).toHaveLength(RECENT_LIMIT)
    expect(recentChats.total).toBe(RECENT_LIMIT)
    expect(groups.find((group) => group.id === "recentProjects")!.items.map((item) => item.title)).toEqual(["Contour", "Catalog"])
    expect(groups.find((group) => group.id === "sections")!.items.map((item) => item.title)).toEqual(["Люди", "Доска задач", "Настройки"])
  })
})

describe("stepIndex", () => {
  it("wraps around and copes with nothing to step through", () => {
    expect(stepIndex(0, -1, 4)).toBe(3)
    expect(stepIndex(3, 1, 4)).toBe(0)
    expect(stepIndex(1, 1, 4)).toBe(2)
    expect(stepIndex(0, 1, 0)).toBe(0)
  })
})
