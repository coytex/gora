import { describe, expect, it } from "vitest"
import { forcedUiLang } from "../demo-mode"

describe("forcedUiLang", () => {
  it("GORA_UI_LANG wins, a demo instance is English by default, otherwise nothing is forced", () => {
    expect(forcedUiLang({})).toBeUndefined()
    expect(forcedUiLang({ GORA_UI_LANG: "ru" })).toBe("ru")
    expect(forcedUiLang({ GORA_UI_LANG: "en" })).toBe("en")
    expect(forcedUiLang({ GORA_DEMO: "1" })).toBe("en")
    expect(forcedUiLang({ GORA_DEMO: "1", GORA_UI_LANG: "ru" })).toBe("ru")
    expect(forcedUiLang({ GORA_DEMO: "0" })).toBeUndefined()
    expect(forcedUiLang({ GORA_UI_LANG: "de" })).toBe("de")
    expect(forcedUiLang({ GORA_UI_LANG: "xx" })).toBeUndefined()
  })
})
