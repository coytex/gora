/**
 * Provider sign-in copy follows the active runtime target: with a server the
 * CLIs and the stored tokens are on the server, never on «этом Mac».
 */
import { describe, expect, it } from "vitest"
import { providerCopy, runtimePlace } from "../runtime-copy"

const local = { kind: "local" as const }
const server = { kind: "server" as const }

describe("provider copy by runtime target", () => {
  it("names this Mac for the local runtime (and before the target is known)", () => {
    expect(runtimePlace(local)).toBe("this computer")
    expect(runtimePlace(null)).toBe("this computer")
    const copy = providerCopy(local)
    expect(copy.onServer).toBe(false)
    expect(copy.notInstalled("Kimi Code CLI")).toBe("Kimi Code CLI не установлен на этом Mac")
    expect(copy.claudeSubscriptionHint).toContain("токен сохраняется на этом Mac")
    expect(copy.claudeSubscriptionHint).toContain("Подтвердите доступ в браузере")
    expect(copy.claudeRunningHint).toBe("Подтвердите доступ в открывшемся браузере.")
    expect(copy.codexChatgptHint).toContain("Codex подключится на этом Mac")
    expect(copy.signOutCodex).toBe("Выйти из Codex на этом Mac?")
    expect(copy.signOutKimi).toBe("Выйти из Kimi на этом Mac? Команда kimi также выйдет из аккаунта.")
  })

  it("names the server for a server runtime, whatever its connection status", () => {
    expect(runtimePlace(server)).toBe("your server")
    const copy = providerCopy(server)
    expect(copy.onServer).toBe(true)
    expect(copy.notInstalled("Cursor CLI")).toBe("Cursor CLI не установлен на сервере")
    expect(copy.claudeSubscriptionHint).toContain("Токен сохраняется на сервере")
    expect(copy.claudeModalSubtitle).toContain("сохраняется на сервере")
    expect(copy.claudeRunningHint).toContain("вставьте полученный код сюда")
    expect(copy.codexChatgptHint).toContain("одноразовый код")
    expect(copy.codexChatgptHint).toContain("подключится на сервере")
    expect(copy.kimiLoginHint).toContain("на сервере")
    expect(copy.signOutCodex).toBe("Выйти из Codex на сервере?")
    expect(copy.signOutKimi).toContain("на сервере")
    for (const text of Object.values(copy)) {
      if (typeof text === "string" && text !== copy.place) expect(text).not.toMatch(/этом Mac|this computer|this Mac/)
    }
    expect(copy.notInstalled("x")).not.toContain("этом Mac")
  })
})
