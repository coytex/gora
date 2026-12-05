import { describe, expect, it } from "vitest"
import { structure as en } from "../locales/en/structure"
import { structure as ru } from "../locales/ru/structure"

describe("the design views' own locale files", () => {
  it("are registered in both languages with a namespace each, so a task only fills its own file", () => {
    for (const catalog of [ru, en] as Record<string, unknown>[]) {
      for (const key of ["designBrand", "designScreens", "designLinks", "designBuild"]) expect(catalog[key]).toBeTypeOf("object")
    }
  })
})
