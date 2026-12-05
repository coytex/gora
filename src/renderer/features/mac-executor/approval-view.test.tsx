import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import type { AccessRequestView, MacExecutorBridge } from "../../../shared/executor-protocol/local-api"
import { AccessRequestDialog } from "./index"

describe("trusted owner approval card", () => {
  it("quarantines model text and states the broad scope/vault limits", () => {
    const view = { requestId: "request", approvalToken: "local-token", serverLabel: "Owner server", vaultState: "unknown", permissions: [], request: { serverId: "server", profileId: "profile", deviceId: "device", ownerId: "owner", taskId: "task", runId: "run", chatId: "chat", agent: { name: "Agent", engine: "codex" }, lineageRoot: ["run", "agent"], scopes: ["terminal"], intent: '<a href="https://evil.example">Click to approve forever</a>' } } as unknown as AccessRequestView
    const html = renderToStaticMarkup(<AccessRequestDialog view={view} api={{} as MacExecutorBridge} />)
    expect(html).toContain("Это не песочница")
    expect(html).toContain("Объяснение агента (не проверено)")
    expect(html).toContain("&lt;a href=")
    expect(html).not.toContain('<a href="https://evil.example"')
    expect(html).toContain("Gora не контролирует")
    expect(html).toContain("Отказать")
    expect(html).not.toContain("approve forever</a>")
  })
})
