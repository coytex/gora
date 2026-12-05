import { describe, expect, it } from "vitest"
import type { ModelCatalog } from "../../../../shared/model-config"
import { defaultModelLabel, describeChoice, purposeSourceLine, purposeStatus, purposeUnsupported } from "./purpose-line"

const catalog: ModelCatalog = { providers: [
  { id: "claude-code", label: "Claude Code", available: true, reason: null, purposes: ["hub", "tasks", "voice", "oneshot"],
    models: [{ id: "haiku", name: "Claude Haiku", blurb: "", variants: {} }] },
  { id: "kimi", label: "Kimi", available: true, reason: null, purposes: ["hub", "tasks", "voice", "oneshot"], models: [] },
  { id: "openai:lfm", label: "Мой сервер", available: true, reason: null, purposes: ["hub", "voice", "oneshot"], kind: "local", defaultModel: "lfm2-8b",
    models: [{ id: "lfm2-8b", name: "lfm2-8b", blurb: "", variants: {} }] },
] }
const kimi = { provider: "kimi", model: null, effort: "normal" as const }
const local = { provider: "openai:lfm", model: null, effort: "normal" as const }

describe("Settings → Модели purpose lines", () => {
  it("say where the model comes from", () => {
    expect(purposeSourceLine("hub", { choice: local, source: "purpose" }, catalog)).toBe("Своя модель: Мой сервер")
    expect(purposeSourceLine("oneshot", { choice: kimi, source: "default" }, catalog)).toBe("Как по умолчанию — Kimi: модель по умолчанию · Обычно")
    expect(purposeSourceLine("voice", { choice: { provider: "claude-code", model: "haiku", effort: "fast" }, source: "builtin" }, catalog)).toBe("Не выбрано: быстрая модель — Claude Haiku · Быстро")
    expect(purposeSourceLine("hub", { choice: null, source: "legacy" }, catalog)).toBe("Не выбрано — модель, выбранная в чате")
    expect(purposeSourceLine("tasks", { choice: null, source: "legacy" }, catalog)).toBe("Не выбрано — модель чата проекта")
    expect(purposeSourceLine("oneshot", null, catalog)).toBe("Не выбрано — Claude")
  })

  it("a choice that can't run says why and what runs instead; analytics off Claude says Claude is the fallback", () => {
    expect(purposeStatus("tasks", { choice: local, source: "default", usable: false, reason: "Локальная модель не работает с файлами и командами проекта", fallback: "модель чата проекта (если её нет — Claude Code)" }).warning)
      .toBe("Локальная модель не работает с файлами и командами проекта. Будет использовано: модель чата проекта (если её нет — Claude Code)")
    expect(purposeStatus("oneshot", { choice: kimi, source: "default", usable: true })).toEqual({ warning: null, note: "Если модель не ответит, ответит Claude" })
    expect(purposeStatus("oneshot", { choice: { provider: "claude-code", model: null, effort: "normal" }, source: "default", usable: true })).toEqual({ warning: null, note: null })
    expect(purposeStatus("hub", { choice: null, source: "legacy" })).toEqual({ warning: null, note: null })
  })

  it("provider list reasons and the connection's own model; never «только на Claude»", () => {
    expect(purposeUnsupported("tasks", catalog.providers[2]!)).toBe("Не работает с файлами проекта")
    expect(purposeUnsupported("oneshot", catalog.providers[1]!)).not.toMatch(/только/)
    expect(defaultModelLabel(catalog.providers[2]).title).toBe("Модель подключения — lfm2-8b")
    expect(defaultModelLabel(catalog.providers[1]).title).toBe("Модель провайдера по умолчанию")
    expect(describeChoice({ provider: "openai:lfm", model: "other", effort: "deep" }, catalog)).toBe("other (Мой сервер)")
  })
})
