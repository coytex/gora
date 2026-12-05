/** «Внешние агенты» card without a DOM: server-rendered with tRPC stubbed. */
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import type { AcpAgentStatus } from "../../../../shared/acp-agent-spec"

const data = vi.hoisted(() => ({ status: undefined as unknown }))

vi.mock("../../../lib/trpc", () => {
  const leaf = (value: () => unknown) => new Proxy({}, { get: (_t, key) => key === "useQuery" ? () => ({ data: value() }) : key === "useMutation" ? () => ({ mutate: () => {}, mutateAsync: async () => ({}), isPending: false }) : key === "invalidate" ? async () => {} : undefined })
  const group = new Proxy({}, { get: (_t, key) => key === "status" ? leaf(() => data.status) : leaf(() => undefined) })
  const utils = new Proxy({}, { get: () => new Proxy({}, { get: () => ({ invalidate: async () => {}, setData: () => {} }) }) })
  return { trpc: new Proxy({ useUtils: () => utils }, { get: (target, key) => key === "useUtils" ? target.useUtils : group }) }
})

import { AcpAgentsCard } from "../acp-agents-card"

const job = { kind: null, phase: "idle", version: null, error: null, finishedAt: null } as AcpAgentStatus["job"]
const agent = (over: Partial<AcpAgentStatus>): AcpAgentStatus => ({
  id: "grok", providerId: "acp:grok", label: "Grok Build", brand: "grok", costKind: "subscription", source: "missing", activeVersion: null,
  pinnedVersion: "1.0.92", updateAvailable: false, installable: true, downloaded: [], previousVersion: null, auth: "unknown", authOptional: false,
  authOptions: [
    { id: "grok.com", kind: "login", hasLogin: true, fields: [] },
    { id: "xai-api-key", kind: "env", hasLogin: false, fields: [{ key: "XAI_API_KEY", secret: true, optional: false, set: false }] },
  ],
  caps: null, job, builtin: false, ...over,
})
const render = (value: AcpAgentStatus[] | undefined) => { data.status = value; return renderToStaticMarkup(<AcpAgentsCard />) }

describe("«Внешние агенты» card", () => {
  it("offers the pinned version to install on an agent that is not there; no sign-in rows before it is installed", () => {
    const html = render([agent({})])
    expect(html).toContain("Внешние агенты")
    expect(html).toContain("Grok Build")
    expect(html).toContain("Не найден")
    expect(html).toContain("Будет поставлена 1.0.92")
    expect(html).toContain(">Установить<")
    expect(html).not.toContain("XAI_API_KEY")
    expect(html).not.toContain("Войти")
    expect(html).not.toContain("ACP")
  })

  it("shows the version that runs, «Последняя», the sign-in state, the login and the key field once it is installed", () => {
    const html = render([agent({ source: "managed", activeVersion: "1.0.92", auth: "signed-out", previousVersion: "1.0.80" })])
    expect(html).toContain("1.0.92")
    expect(html).toContain("Последняя")
    expect(html).toContain("Нужен вход")
    expect(html).toContain("Войти")
    expect(html).toContain("XAI_API_KEY")
    expect(html).toContain("Откатить к 1.0.80")
    expect(html).not.toContain(">Установить<")
  })

  it("offers the update when the pinned version is newer than the one that runs", () => {
    const html = render([agent({ source: "managed", activeVersion: "1.0.80", updateAvailable: true })])
    expect(html).toContain(">Обновить<")
    expect(html).toContain("Установлен 1.0.80")
    expect(html).toContain("Будет поставлена 1.0.92")
    expect(html).not.toContain("Последняя")
  })

  it("says what the agent reported about itself, and a stored key is shown as stored, never its value", () => {
    const html = render([agent({
      source: "managed", activeVersion: "1.0.92", auth: "signed-in",
      authOptions: [{ id: "xai-api-key", kind: "env", hasLogin: false, fields: [{ key: "XAI_API_KEY", secret: true, optional: false, set: true }] }],
      caps: { loadSession: true, image: true, audio: false, embeddedContext: true, mcpHttp: true, mcpSse: true, modes: ["plan"], modeVia: "mode", modeOptionId: null, configOptions: [], authMethods: [], agentName: "Grok", version: "1.0.92", models: [{ id: "a", name: "A" }, { id: "b", name: "B" }], defaultModelId: "a", reasoning: null, authenticated: true, fingerprint: "x", checkedAt: 1 },
    })])
    expect(html).toContain("Вход выполнен")
    expect(html).toContain("Моделей: 2")
    expect(html).toContain("режим плана: да")
    expect(html).toContain("XAI_API_KEY: сохранено")
  })

  it("shows the install job: working, failed with the reason, done", () => {
    expect(render([agent({ job: { ...job, kind: "install", phase: "downloading", version: "1.0.92" } })])).toContain("Скачиваю 1.0.92…")
    expect(render([agent({ job: { ...job, kind: "install", phase: "failed", error: "checksum: sha256 differs" } })])).toContain("Файл не прошёл проверку контрольной суммы и удалён")
    expect(render([agent({ source: "managed", activeVersion: "1.0.92", job: { ...job, kind: "install", phase: "done", version: "1.0.92", finishedAt: 1 } })])).toContain("Установлено 1.0.92")
  })

  it("shows a loading line until the status arrives", () => {
    expect(render(undefined)).toContain("Загружаем")
  })
})
