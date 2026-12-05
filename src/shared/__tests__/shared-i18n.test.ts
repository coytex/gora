import { describe, expect, it } from "vitest"
import { catalogs } from "../i18n/catalogs"
import { createTranslator, type Params } from "../i18n"
import { customAcpTemplates } from "../custom-acp"
import { executorScopeShort, executorStandingScopeShort } from "../executor-protocol/local-api"
import { choiceLabel, modelBlurb, modelDisplayName } from "../model-config"
import { greeting, moodLine, recapLine } from "../today-mood"
import { relationshipLabel } from "../person-relationship"
import { lessonLanguageLabel } from "../lesson-languages"

const translate = createTranslator(catalogs)
const en = (key: string, params?: Params) => translate("en", key, params)

describe("shared helpers follow the translator", () => {
  it("names the ACP templates in both languages", () => {
    expect(customAcpTemplates().find((t) => t.id === "claude-acp")?.label).toBe("Claude Code (через ACP)")
    expect(customAcpTemplates(en).find((t) => t.id === "claude-acp")?.label).toBe("Claude Code (via ACP)")
    expect(customAcpTemplates(en).find((t) => t.id === "custom")?.label).toBe("Custom ACP agent")
  })
  it("translates scopes, models, mood, relationships and lesson languages", () => {
    expect(executorScopeShort("terminal")).toBe("Терминал")
    expect(executorStandingScopeShort("files.rw", en)).toBe("Files in the home folder")
    expect(choiceLabel({ provider: "codex", model: "gpt-6-luna", effort: "deep" }, undefined, en)).toBe("GPT-6 Luna · Deep")
    expect(modelDisplayName("auto", null, en)).toBe("Auto")
    expect(modelBlurb("sonnet", en)).toBe("A balance of speed and quality — for everyday use")
    expect(greeting(8, "Anna", en)).toBe("Good morning, Anna")
    expect(recapLine({ habitsDone: 1, tasksDone: 2, remindersDone: 0, diaryWritten: true }, en)).toBe("Today you did: ✓ 1 habit, ✓ 2 tasks, ✓ diary entry")
    const input = { hour: 10, isWeekend: false, ring: { done: 0, total: 3, habits: { done: 0, total: 0 } }, eventsLeft: 2, nextEventTime: "14:00", followUps: 0, birthdayToday: null, topGoal: null, milestone: null }
    expect(moodLine(input, en)).toBe("2 more events today, next at 14:00")
    expect(relationshipLabel("other", en)).toBe("Other")
    expect(relationshipLabel("ex")).toBe("Бывший партнёр")
    expect(lessonLanguageLabel("de", en)).toBe("German")
    expect(lessonLanguageLabel("de")).toBe("Немецкий")
  })
})
