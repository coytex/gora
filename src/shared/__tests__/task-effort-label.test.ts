/** A task's stored effort as the owner reads it on the task card. */
import { describe, expect, it } from "vitest"
import { catalogs } from "../i18n/catalogs"
import { createTranslator, type Params } from "../i18n"
import { taskEffortLabel } from "../task-effort"

const translate = createTranslator(catalogs)
const ru = (key: string, params?: Params) => translate("ru", key, params)
const en = (key: string, params?: Params) => translate("en", key, params)

describe("taskEffortLabel", () => {
  it("names «Ультракод» and its level with the shared labels instead of the raw id", () => {
    expect(taskEffortLabel("ultra:low", ru)).toBe("Ультракод · Низкий")
    expect(taskEffortLabel("ultra", ru)).toBe("Ультракод")
    expect(taskEffortLabel("ultra:xhigh", en)).toBe(`${en("shared.model.ultra.label")} · ${en("shared.model.level.xhigh")}`)
  })

  it("names a plain level, and keeps a provider's own word as it is", () => {
    expect(taskEffortLabel("high", ru)).toBe("Высокий")
    expect(taskEffortLabel("max", ru)).toBe("Максимум")
    expect(taskEffortLabel("turbo", ru)).toBe("turbo")
    expect(taskEffortLabel("ultra:turbo", ru)).toBe("Ультракод · turbo")
    expect(taskEffortLabel("ultra:", ru)).toBe("ultra:")
  })

  it("the task card line carries the label, not the id", () => {
    expect(ru("macDock.taskStatus.effort", { effort: taskEffortLabel("high", ru) })).toBe("размышление: Высокий")
    expect(en("macDock.taskStatus.effort", { effort: taskEffortLabel("high", en) })).toBe(`effort: ${en("shared.model.level.high")}`)
  })
})
