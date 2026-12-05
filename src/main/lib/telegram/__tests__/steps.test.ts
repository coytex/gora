import { describe, expect, it } from "vitest"
import { describeStep } from "../steps"
import { textsFor } from "../texts"

describe("describeStep", () => {
  const ru = textsFor("ru")
  const en = textsFor("en")
  it("gives built-in tools an icon and a short label in the bot's language", () => {
    expect(describeStep(ru, "Bash")).toEqual({ icon: "⚙️", label: "Выполняю команду" })
    expect(describeStep(ru, "Grep")).toEqual({ icon: "🔎", label: "Ищу в файлах" })
    expect(describeStep(en, "MultiEdit")).toEqual({ icon: "✏️", label: "Editing a file" })
    expect(describeStep(en, "Task")).toEqual({ icon: "🤖", label: "Calling a helper" })
    expect(describeStep(en, "WebSearch")!.icon).toBe("🌐")
  })
  it("never prints a server or tool identifier: MCP tools are matched by their tool part, unknown ones get one generic label", () => {
    expect(describeStep(ru, "mcp__gora-life__project_manager")).toEqual({ icon: "🗂", label: "Смотрю проекты и задачи" })
    expect(describeStep(ru, "mcp__gora-life__telegram_history")).toEqual({ icon: "💬", label: "Читаю переписку" })
    expect(describeStep(ru, "mcp__docs__documents")).toEqual({ icon: "📄", label: "Работаю с документами" })
    expect(describeStep(en, "mcp__fs__read")).toEqual({ icon: "📖", label: "Reading a file" })
    expect(describeStep(ru, "mcp__some-server__weird_tool")).toEqual({ icon: "🛠️", label: "Работаю с инструментом" })
    expect(describeStep(ru, "Fancy thing")).toEqual({ icon: "🛠️", label: "Работаю с инструментом" })
    expect(describeStep(ru, "")!.label).toBe("Работаю с инструментом")
    // Different unknown tools carry one and the same line, so a stream of them folds into «×N».
    expect(describeStep(ru, "a_tool")).toEqual(describeStep(ru, "mcp__x__b_tool"))
  })
  it("shows no step at all for the tool-search meta tools", () => {
    expect(describeStep(ru, "ToolSearch")).toBeNull()
    expect(describeStep(en, "mcp__x__tool_search")).toBeNull()
  })
})
