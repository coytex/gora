import { describe, expect, it } from "vitest"
import { catalogs } from "../../../../shared/i18n/catalogs"
import { createTranslator, type Params } from "../../../../shared/i18n"
import type { SubagentCatalogEntry } from "../../../../shared/subagent-selection"
import { checkModelAgainstCatalog, checkTaskModel, parseModelId } from "../model-catalog"
import { pendingPlanMessageKey, lastAssistantMessageKey } from "../chat-attention"
import {
  attentionReasons,
  capitalizeReason,
  isModelUnavailableError,
  taskAttention,
} from "../../../../shared/task-attention"

function codex(models: string[], overrides: Partial<SubagentCatalogEntry> = {}): SubagentCatalogEntry {
  return {
    id: "codex", label: "Codex", codingSubagentSupported: true, configured: true, available: true, detail: null,
    modelSource: "runtime", models: models.map(id => ({ id, name: id })), supportsProviderDefault: true,
    defaultModelId: models[0] ?? null, allowsCustomModel: false, stale: false, ...overrides,
  }
}

const CURRENT = ["gpt-6-luna", "gpt-5.6-terra", "gpt-5.6-luna"]

describe("task model validation against the provider catalog", () => {
  it("parses the reasoning suffix", () => {
    expect(parseModelId("gpt-6.1-sol[xhigh]")).toEqual({ base: "gpt-6.1-sol", effort: "xhigh" })
    expect(parseModelId("gpt-6-luna")).toEqual({ base: "gpt-6-luna", effort: null })
  })

  it("substitutes the dropped gpt-6.1-sol with the closest model and keeps [xhigh]", () => {
    expect(checkModelAgainstCatalog("gpt-6.1-sol[xhigh]", codex(CURRENT))).toEqual({
      status: "substituted", from: "gpt-6.1-sol[xhigh]", model: "gpt-6-luna[xhigh]", available: CURRENT,
    })
  })

  it("keeps the suffix with per-effort catalog ids too", () => {
    const ids = ["gpt-5.6-luna[low]", "gpt-6-luna[medium]", "gpt-6-luna[xhigh]", "gpt-5.6-terra[xhigh]"]
    expect(checkModelAgainstCatalog("gpt-6.1-sol[xhigh]", codex(ids))).toMatchObject({ status: "substituted", model: "gpt-6-luna[xhigh]" })
  })

  it("accepts current models, with or without a suffix", () => {
    expect(checkModelAgainstCatalog("gpt-6-luna", codex(CURRENT))).toEqual({ status: "ok", model: "gpt-6-luna" })
    expect(checkModelAgainstCatalog("gpt-5.6-terra[xhigh]", codex(CURRENT))).toEqual({ status: "ok", model: "gpt-5.6-terra[xhigh]" })
    expect(checkModelAgainstCatalog(null, codex(CURRENT))).toEqual({ status: "ok", model: null })
  })

  it("never refuses or substitutes when the catalog cannot answer", () => {
    expect(checkModelAgainstCatalog("gpt-6.1-sol", codex([], { available: false, modelSource: "unavailable" })).status).toBe("unchecked")
    expect(checkModelAgainstCatalog("gpt-6.1-sol", codex(CURRENT, { stale: true })).status).toBe("unchecked")
    expect(checkModelAgainstCatalog("my-model", codex(["my-model"], { allowsCustomModel: true, modelSource: "configured" })).status).toBe("unchecked")
    expect(checkModelAgainstCatalog("gpt-6.1-sol", undefined).status).toBe("unchecked")
  })

  it("keeps a full Claude id instead of swapping it for the closest alias (default = Opus on Max)", () => {
    const claude = codex(["default", "opus", "sonnet", "haiku"], { id: "claude-code", label: "Claude Code", defaultModelId: null })
    for (const model of ["claude-sonnet-5-5", "claude-haiku-5-5", "claude-opus-5-5[1m]"]) {
      expect(checkModelAgainstCatalog(model, claude)).toMatchObject({ status: "unchecked", model })
    }
    expect(checkModelAgainstCatalog("sonnet", claude)).toEqual({ status: "ok", model: "sonnet" })
    // A level is `--effort` beside a Claude model, never part of its id: the turn runs on the alias.
    expect(checkModelAgainstCatalog("opus[high]", claude)).toMatchObject({ status: "substituted", model: "opus", from: "opus[high]" })
    expect(checkModelAgainstCatalog("opus[ultra]", claude)).toMatchObject({ status: "substituted", model: "opus" })
    // `[1m]` is part of the name: kept as is.
    expect(checkModelAgainstCatalog("sonnet[1m]", claude)).toEqual({ status: "ok", model: "sonnet[1m]" })
    // Only Claude Code takes full Claude ids; elsewhere the alias check still applies.
    expect(checkModelAgainstCatalog("claude-sonnet-5-5", codex(CURRENT))).toMatchObject({ status: "substituted" })
  })

  it("treats a failing catalog loader (offline) as unchecked", async () => {
    await expect(checkTaskModel("codex", "gpt-6.1-sol", async () => { throw new Error("offline") }))
      .resolves.toMatchObject({ status: "unchecked", model: "gpt-6.1-sol" })
    await expect(checkTaskModel("codex", "gpt-6.1-sol[xhigh]", async () => ({ providers: [codex(CURRENT)] })))
      .resolves.toMatchObject({ status: "substituted", model: "gpt-6-luna[xhigh]" })
  })
})

describe("attention reason helper", () => {
  it("recognizes model-unavailable failures", () => {
    expect(isModelUnavailableError('Model "gpt-6.1-sol[xhigh]" is not available')).toBe(true)
    expect(isModelUnavailableError("Stalled: no engine activity for 61 min")).toBe(false)
  })

  it("builds the three reasons", () => {
    const now = 10_000_000
    expect(taskAttention({ status: "failed", error: 'Model "gpt-6.1-sol[xhigh]" is not available', updatedAt: 1, finishedAt: 5 }, now))
      .toEqual({ kind: "failed", reason: attentionReasons().modelUnavailable, since: 5, error: 'Model "gpt-6.1-sol[xhigh]" is not available', modelUnavailable: true })
    expect(taskAttention({ status: "failed", error: "boom\nstack", updatedAt: 1 }, now)).toMatchObject({ reason: "ошибка: boom", error: "boom" })
    expect(taskAttention({ status: "stalled", lastActivityAt: now - 60 * 60_000, updatedAt: 1 }, now))
      .toMatchObject({ kind: "stalled", reason: "нет активности 60 мин" })
    expect(taskAttention({ status: "needs_input", updatedAt: 7 }, now)).toMatchObject({ kind: "needs_input", reason: "ждёт ответа владельца", since: 7 })
    for (const status of ["running", "queued", "done", "cancelled"]) expect(taskAttention({ status, updatedAt: 1 }, now)).toBeNull()
    expect(capitalizeReason(attentionReasons().modelUnavailable)).toBe("Ошибка: модель недоступна")
  })

  it("speaks the language of the translator it is given", () => {
    const en = (key: string, params?: Params) => createTranslator(catalogs)("en", key, params)
    expect(taskAttention({ status: "failed", error: "boom", updatedAt: 1 }, 0, en)).toMatchObject({ reason: "error: boom" })
    expect(taskAttention({ status: "stalled", lastActivityAt: 0, updatedAt: 1 }, 5 * 60_000, en)).toMatchObject({ reason: "no activity for 5 min" })
    expect(capitalizeReason(attentionReasons(en).waitingForOwner)).toBe("Waiting for your reply")
  })
})

describe("chat plan-approval attention", () => {
  const plan = (id: string) => ({ id, role: "assistant", parts: [{ type: "tool-ExitPlanMode", output: {} }] })
  it("is pending only while the newest message is the plan", () => {
    expect(pendingPlanMessageKey([{ id: "u", role: "user" }, plan("a1")])).toBe("a1")
    // answered: a later user message
    expect(pendingPlanMessageKey([plan("a1"), { id: "u2", role: "user" }])).toBeNull()
    // the work went on: a later assistant turn without a plan
    expect(pendingPlanMessageKey([plan("a1"), { id: "u2", role: "user" }, { id: "a2", role: "assistant", parts: [{ type: "text" }] }])).toBeNull()
    expect(lastAssistantMessageKey([plan("a1"), { id: "u2", role: "user" }])).toBe("a1")
  })
})
