import { describe, expect, it } from "vitest"
import { catalogKeys, createTranslator, type Catalog, type Locale } from "../index"
import { catalogs } from "../catalogs"
import { adaptToPlatform } from "../locales/platform-vocabulary"

const ru = (platform: string | undefined, text: string) => adaptToPlatform("ru", platform, text)
const en = (platform: string | undefined, text: string) => adaptToPlatform("en", platform, text)

describe("platform wording", () => {
  it("says «компьютер» where the pack says «Mac» on Windows and Linux", () => {
    for (const platform of ["win32", "linux"]) {
      expect(ru(platform, "Ключи, вход и команды применяются на этом Mac")).toBe("Ключи, вход и команды применяются на этом компьютере")
      expect(ru(platform, "Сервер не узнал этот Mac, подключитесь заново")).toBe("Сервер не узнал этот компьютер, подключитесь заново")
      expect(ru(platform, "Поиск тем в редакторах этого Mac")).toBe("Поиск тем в редакторах этого компьютера")
      expect(ru(platform, "Папка на Mac")).toBe("Папка на компьютере")
      expect(ru(platform, "С этого Mac")).toBe("С этого компьютера")
      expect(ru(platform, "Mac не в сети")).toBe("Компьютер не в сети")
      expect(ru(platform, "Живёт на этом Mac")).toBe("Живёт на этом компьютере")
      // a fragment that fills «на {where}» is not a sentence: no capital
      expect(ru(platform, "этом Mac")).toBe("этом компьютере")
      expect(ru(platform, "Этот Mac (локально)")).toBe("Этот компьютер (локально)")
      expect(en(platform, "Recordings from your phone and this Mac are recognised")).toBe("Recordings from your phone and this computer are recognised")
      expect(en(platform, "Folder on Mac")).toBe("Folder on the computer")
    }
  })

  it("names the file manager of the platform", () => {
    expect(ru("win32", "Показать в Finder")).toBe("Показать в Проводнике")
    expect(ru("linux", "Показать в Finder")).toBe("Показать в папке")
    expect(ru("win32", "Открыть в Finder")).toBe("Открыть в Проводнике")
    expect(ru("linux", "Открыть в Finder")).toBe("Открыть в файловом менеджере")
    expect(ru("win32", "Скопируйте файлы здесь или в Finder")).toBe("Скопируйте файлы здесь или в Проводнике")
    expect(en("win32", "Show in Finder")).toBe("Show in Explorer")
    expect(en("linux", "Show in Finder")).toBe("Show in folder")
  })

  it("keeps the Mac, an unknown platform and OS-family names as they are", () => {
    for (const platform of ["darwin", undefined]) {
      expect(ru(platform, "на этом Mac, Показать в Finder")).toBe("на этом Mac, Показать в Finder")
      expect(ru(platform, "⌘K")).toBe("⌘K")
    }
    expect(ru("win32", "macOS и Linux")).toBe("macOS и Linux")
    expect(ru("win32", "Отдельные списки для macOS/Linux и Windows")).toBe("Отдельные списки для macOS/Linux и Windows")
    expect(ru("linux", "MacBook")).toBe("MacBook")
  })

  it("writes shortcut glyphs as words inside a message", () => {
    expect(ru("linux", "Поиск по Gora (⌘K)")).toBe("Поиск по Gora (Ctrl+K)")
    expect(en("win32", "Press ⌘⇧P")).toBe("Press Ctrl+Shift+P")
  })

  it("lets a key carry its own platform variant, and never rewrites filled placeholders", () => {
    const pack: Partial<Record<Locale, Catalog>> = {
      ru: { a: { hint: "берёт язык macOS", "hint@other": "берёт язык системы", where: "на этом Mac: {name}" } },
      en: { a: { hint: "follows macOS", "hint@other": "follows the system", where: "on this Mac: {name}" } },
    }
    let platform: string | undefined = "win32"
    const tr = createTranslator(pack, { platform: () => platform })
    expect(tr("ru", "a.hint")).toBe("берёт язык системы")
    expect(tr("en", "a.hint")).toBe("follows the system")
    expect(tr("ru", "a.where", { name: "Mac" })).toBe("на этом компьютере: Mac")
    platform = "darwin"
    expect(tr("ru", "a.hint")).toBe("берёт язык macOS")
    expect(tr("ru", "a.where", { name: "Mac" })).toBe("на этом Mac: Mac")
    platform = undefined
    expect(tr("en", "a.hint")).toBe("follows macOS")
  })

  it("the language hint of the real packs follows the system on Windows and Linux", () => {
    const tr = createTranslator(catalogs, { platform: () => "linux" })
    expect(tr("ru", "settingsGeneral.appearanceTab.languageHint")).toBe(tr("ru", "settingsGeneral.appearanceTab.languageHint@other"))
  })

  it("has a variant key in both languages whenever one language has it", () => {
    const variants = (locale: Locale) => catalogKeys(catalogs[locale]).filter(key => key.includes("@")).sort()
    expect(variants("en")).toEqual(variants("ru"))
  })
})
