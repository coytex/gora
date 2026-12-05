import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, it, vi } from "vitest"
import type { ProviderRow } from "../../../shared/provider-rows"

const rows: ProviderRow[] = [
  { id: "claude-code", kind: "claude", name: "Claude", status: "ok", via: "accounts", detail: "2", modelProviderId: "claude-code", modelCount: 4, modelTotal: null, usedFor: ["hub", "voice"] },
  { id: "codex", kind: "codex", name: "Codex", status: "off", via: null, detail: null, modelProviderId: "codex", modelCount: null, modelTotal: null, usedFor: [] },
  { id: "openai:o", kind: "compatible", name: "Outrun", status: "ok", via: "key", detail: "api.outrun.to", modelProviderId: "openai:o", modelCount: 6, modelTotal: 107, usedFor: [], baseUrl: "https://api.outrun.to/v1", hasApiKey: true, presetId: "outrun", claudeCode: true },
  { id: "openai:d", kind: "compatible", name: "Hermes", status: "down", via: "server", detail: "qwen:8080", modelProviderId: "openai:d", modelCount: null, modelTotal: null, usedFor: [], reason: "Не отвечает", baseUrl: "http://qwen:8080/v1", hasApiKey: false, presetId: null, claudeCode: false },
  { id: "acp:x", kind: "acp", name: "Qwen Code", status: "ok", via: "command", detail: "qwen", modelProviderId: "acp:x", modelCount: null, modelTotal: null, usedFor: [] },
]
const query = (data: unknown) => ({ data, isLoading: false, error: null, refetch: vi.fn() })
const mutation = () => ({ mutateAsync: vi.fn(), isPending: false })
vi.mock("../../lib/trpc", () => {
  const leaf = (path: string) => ({
    useQuery: () => query(path === "providers.list" ? rows : undefined),
    useMutation: () => mutation(),
    invalidate: vi.fn(), fetch: vi.fn(),
  })
  const group = (name: string) => new Proxy({}, { get: (_t, proc: string) => leaf(`${name}.${proc}`) })
  const trpc: Record<string, unknown> = new Proxy({}, { get: (_t, name: string) => name === "useUtils" ? () => new Proxy({}, { get: (_x, g: string) => group(g) }) : group(name) })
  return { trpc }
})
vi.mock("../settings/settings-state", async () => { const { atom } = await import("jotai"); return { settingsRouteAtom: atom({ group: "ai", section: "providers" }) } })
vi.mock("../limits/limits-page", () => ({ LimitsPage: ({ title }: { title?: string }) => <section data-settings-section="limits"><h2>{title}</h2></section> }))
vi.mock("../../components/dialogs/settings-tabs/agents-models-tab", () => ({ AgentsModelsTab: () => null }))
vi.mock("../../components/dialogs/settings-tabs/agents-acp-agents-tab", () => ({ AgentsAcpAgentsTab: () => null }))
vi.mock("./providers-panel", () => ({ CustomAgentCard: () => null, useInvalidateProviders: () => async () => undefined, useProvidersOverview: () => query(undefined), ClaudeCard: () => null, CodexCard: () => null, CursorCard: () => null, KimiCard: () => null, OpenRouterCard: () => null }))

const { TooltipProvider } = await import("../../components/ui/tooltip")
const { Dialog } = await import("../../components/ui/dialog")
const { ProvidersPage } = await import("./provider-list")
const { PickStep, FormStep } = await import("./add-provider-dialog")
const { getProviderPreset } = await import("../../../shared/provider-presets")

it("lists every connection with status, how it connects, shown/total models and what it is used for; unconnected ones offer «Подключить»", () => {
  const html = renderToStaticMarkup(<TooltipProvider><ProvidersPage /></TooltipProvider>)
  expect(html).toContain("подписка · аккаунтов: 2")
  expect(html).toContain("4 модели")
  expect(html).toContain("чат, голос")
  expect(html).toContain("6 из 107 моделей")
  expect(html).toContain("ключ · api.outrun.to")
  expect(html).toContain("Не отвечает")
  expect(html.match(/Подключить</g)).toHaveLength(1)
  expect(html).toContain("Добавить провайдера")
  // The Claude Code badge on the provider whose endpoint Claude Code uses.
  expect(html).toContain(">Claude Code<")
  // Limits sit on the same page; external helpers and the own endpoint hide in one collapsed «Дополнительно».
  expect(html).toContain("<h2>Лимиты</h2>")
  expect(html).toContain("Дополнительно")
  expect(html).not.toContain("ACP")
  expect(html).toContain("Внешние помощники и свой адрес для Claude Code")
  expect(html).not.toContain("Qwen Code</span>")
  // The page says what it is once, under the title: no second intro paragraph.
  expect(html.match(/Подключения к моделям/g)).toHaveLength(1)
  // The old «Аккаунты Anthropic» anchor lands on the Claude row.
  expect(html).toContain('data-settings-section="accounts"')
})

it("the add dialog's first step groups presets by how you connect: accounts, API keys (Outrun, OpenRouter…), own servers and an address-only option", () => {
  const html = renderToStaticMarkup(<Dialog open><PickStep onPreset={() => {}} onBuiltin={() => {}} /></Dialog>)
  for (const text of ["Подписка или аккаунт", "API-ключ (OpenAI-совместимый)", "На своём сервере", "Claude", "ChatGPT / Codex", "Kimi", "Cursor", "Outrun", "OpenRouter", "OpenAI", "Ollama", "LM Studio", "Другой, по адресу"]) expect(html).toContain(text)
  expect(html.indexOf("Подписка или аккаунт")).toBeLessThan(html.indexOf("API-ключ"))
  expect(html.indexOf("API-ключ")).toBeLessThan(html.indexOf("На своём сервере"))
  // The tiles say how each one connects, so «Kimi» and «Kimi / Moonshot» are not mistaken for duplicates.
  expect(html).toContain("по подписке")
  expect(html).toContain("по ключу")
})

it("the form step prefills the preset's address and name, hides the key of an own-server preset behind «Нужен ключ?» and has «Проверить» and «Добавить»", () => {
  const outrun = renderToStaticMarkup(<Dialog open><FormStep preset={getProviderPreset("outrun")!} onBack={() => {}} onCancel={() => {}} onCreated={() => {}} /></Dialog>)
  expect(outrun).toContain('value="https://api.outrun.to/v1"')
  expect(outrun).toContain('value="Outrun"')
  expect(outrun).toContain('type="password"')
  expect(outrun).toContain("Проверить")
  expect(outrun).toContain("Нет списка моделей? Введите id вручную")
  const ollama = renderToStaticMarkup(<Dialog open><FormStep preset={getProviderPreset("ollama")!} onBack={() => {}} onCancel={() => {}} onCreated={() => {}} /></Dialog>)
  expect(ollama).toContain('value="http://localhost:11434/v1"')
  expect(ollama).not.toContain('type="password"')
  expect(ollama).toContain("Нужен ключ?")
})
