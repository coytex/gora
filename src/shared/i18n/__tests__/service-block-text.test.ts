import { describe, expect, it } from "vitest"
import { catalogs } from "../catalogs"

const read = (catalog: unknown, path: string): string => path.split(".").reduce((node, part) => (node as Record<string, unknown>)[part], catalog) as string

describe("the owner is told when a background service blocks the private cloud, and where to stop it", () => {
  it("ru and en name services and the Stop in the Mac panel, and no longer promise an automatic resume", () => {
    for (const [lang, stop, section] of [["ru", "«Стоп»", "«Запущено на Mac»"], ["en", "“Stop”", "“Running on this Mac”"]] as const) {
      const catalog = (catalogs as Record<string, unknown>)[lang]
      const blocked = read(catalog, "life.vault.broadControlBlocked")
      expect(blocked, lang).toContain(stop)
      expect(blocked, lang).toContain(section)
      const card = read(catalog, "core.diskCards.cloud.pausedForControl")
      expect(card, lang).toMatch(/сервис|service/i)
      expect(card, lang).not.toMatch(/вернётся само|resume automatically/)
    }
  })
})
