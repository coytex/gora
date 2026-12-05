import { describe, expect, it } from "vitest"
import { mcpLineText, summarizeMcp, summarizePlan } from "./overview-model"

describe("summarizePlan", () => {
  const plan = [
    "# Каркас правого дока",
    "",
    "Нужно собрать **два дока** без перекрытий.",
    "",
    "## Шаги",
    "- [ ] Модель и `useDock()`",
    "- [x] Вкладки",
    "1. Подключение",
    "",
    "## Тесты",
    "```ts",
    "const ignored = 1",
    "```",
    "Тесты на 120 порядков открытия.",
  ].join("\n")

  it("takes the first H1 as the title", () => {
    expect(summarizePlan(plan).title).toBe("Каркас правого дока")
  })

  it("builds the excerpt from the first three text lines without markdown marks", () => {
    expect(summarizePlan(plan).excerpt).toBe("Нужно собрать два дока без перекрытий. Модель и useDock() Вкладки")
  })

  it("counts the sections", () => {
    expect(summarizePlan(plan).sections).toBe(2)
  })

  it("skips code blocks", () => {
    expect(summarizePlan("# T\n```\nsecret\n```\nтекст").excerpt).toBe("текст")
  })

  it("an empty or missing plan is just «План»", () => {
    for (const empty of ["", null, undefined]) {
      expect(summarizePlan(empty)).toEqual({ title: "План", excerpt: "", sections: 0 })
    }
  })

  it("keeps the text of links", () => {
    expect(summarizePlan("# T\nСм. [спеку](https://example.com/a)").excerpt).toBe("См. спеку")
  })
})

describe("MCP line", () => {
  it("says how many servers and how many failed", () => {
    const servers = [
      { name: "a", status: "connected" as const },
      { name: "b", status: "connected" as const },
      { name: "c", status: "connected" as const },
      { name: "d", status: "failed" as const },
    ]
    expect(mcpLineText(summarizeMcp(servers))).toBe("MCP · 4 сервера, 1 с ошибкой")
  })

  it("agrees the word with the number", () => {
    const some = (n: number) => Array.from({ length: n }, (_, i) => ({ name: String(i), status: "connected" as const }))
    expect(mcpLineText(summarizeMcp(some(1)))).toBe("MCP · 1 сервер")
    expect(mcpLineText(summarizeMcp(some(5)))).toBe("MCP · 5 серверов")
    expect(mcpLineText(summarizeMcp(some(21)))).toBe("MCP · 21 сервер")
  })

  it("mentions servers that wait for a login", () => {
    const servers = [
      { name: "a", status: "needs-auth" as const },
      { name: "b", status: "needs-auth" as const },
      { name: "c", status: "pending" as const },
    ]
    expect(mcpLineText(summarizeMcp(servers))).toBe("MCP · 3 сервера, 2 требуют входа")
  })

  it("no servers", () => {
    expect(mcpLineText(summarizeMcp(null))).toBe("MCP · не подключены")
    expect(mcpLineText(summarizeMcp([]))).toBe("MCP · не подключены")
  })
})
