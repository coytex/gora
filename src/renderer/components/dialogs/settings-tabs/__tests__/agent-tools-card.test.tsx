/** «Программы для агентов по умолчанию» without a DOM: server-rendered with tRPC stubbed. */
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import { TooltipProvider } from "../../../ui/tooltip"

const data = vi.hoisted(() => ({ server: undefined as unknown, mac: undefined as unknown, kind: "remote" }))

vi.mock("../../../../lib/trpc", () => {
  const leaf = (value: () => unknown): unknown =>
    new Proxy({}, { get: (_t, key) => key === "useQuery" ? () => ({ data: value() }) : key === "useMutation" ? () => ({ mutate: () => {}, isPending: false }) : key === "invalidate" ? async () => {} : undefined })
  const trpc = {
    agentTools: new Proxy({}, { get: (_t, key) => key === "status" ? leaf(() => data.server) : leaf(() => undefined) }),
    agentToolsLocal: new Proxy({}, { get: (_t, key) => key === "status" ? leaf(() => data.mac) : leaf(() => undefined) }),
    useUtils: () => ({ agentTools: { status: { invalidate: async () => {} } }, agentToolsLocal: { status: { invalidate: async () => {} } } }),
  }
  return { trpc }
})
vi.mock("../../../../lib/runtime-target", () => ({ useRuntimeTarget: () => ({ target: { kind: data.kind, status: "ready" } }) }))
vi.mock("../../../ui/confirm-dialog", () => ({ confirmDialog: async () => true }))

import { AgentToolsCard } from "../agent-tools-card"

const tool = (state: string, extra: Record<string, unknown> = {}) => [{
  id: "cli-anything", name: "CLI-Anything", homepage: "https://github.com/HKUDS/CLI-Anything",
  status: { id: "cli-anything", target: "server", state, version: null, pinnedVersion: "0.4.1", outdated: false, auto: true, error: null, ...extra },
}]
const render = () => renderToStaticMarkup(<TooltipProvider><AgentToolsCard serverReady /></TooltipProvider>)

describe("the default agent tools card", () => {
  it("lists CLI-Anything for the server and this Mac with status, version and the automatic switch", () => {
    data.kind = "remote"
    data.server = tool("installed", { version: "0.4.1" })
    data.mac = tool("installing")
    const html = render()
    expect(html).toContain("Программы для агентов по умолчанию")
    expect(html).toContain("CLI-Anything")
    expect(html).toContain("Сервер")
    expect(html).toContain("Этот Mac")
    expect(html).toContain("Установлено")
    expect(html).toContain("Версия 0.4.1")
    expect(html).toContain("Ставится…")
    expect(html).toContain("Ставить автоматически")
    expect(html).toContain("Обновить")
    expect(html).toContain("Удалить")
    expect(html).toContain('role="switch"')
  })

  it("words an error with its reason and shows «Выключено» for a tool switched off", () => {
    data.kind = "remote"
    data.server = tool("disabled", { auto: false })
    data.mac = tool("error", { error: { code: "python-missing", detail: "" } })
    const html = render()
    expect(html).toContain("Выключено")
    expect(html).toContain("Нужен Python 3.10+: установите через python.org или Homebrew")
  })

  it("shows only «Этот Mac» when the app runs by itself, and only the server in a browser", () => {
    data.kind = "local"
    data.server = tool("installed", { version: "0.4.1" })
    data.mac = tool("absent")
    expect(render()).not.toContain("Сервер")
    data.kind = "remote"
    data.mac = undefined
    const html = render()
    expect(html).toContain("Сервер")
    expect(html).not.toContain("Этот Mac")
  })
})
