import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { configureLocaleStore, currentLocale, setOwnerLocale, tm, withLocale } from "../i18n"

afterEach(() => configureLocaleStore(null))

describe("main-process language", () => {
  it("defaults to Russian, keeps the owner's choice on disk and reads it back", () => {
    const path = join(mkdtempSync(join(tmpdir(), "gora-locale-")), "ui-locale.json")
    configureLocaleStore(path)
    expect(currentLocale()).toBe("ru")
    expect(tm("common.cancel")).toBe("Отмена")
    setOwnerLocale("en")
    expect(tm("common.cancel")).toBe("Cancel")
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ locale: "en" })
    configureLocaleStore(path)
    expect(currentLocale()).toBe("en")
  })

  it("lets one call chain speak another language", async () => {
    configureLocaleStore(join(mkdtempSync(join(tmpdir(), "gora-locale-")), "ui-locale.json"))
    const inside = await withLocale("en", async () => { await Promise.resolve(); return tm("common.cancel") })
    expect(inside).toBe("Cancel")
    expect(tm("common.cancel")).toBe("Отмена")
  })
})
