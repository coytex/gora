/**
 * Settings → Devices → «Браузеры»: the owner makes the role explicit. «Для себя» mints an owner code, «Для команды» the chosen
 * team role; every browser shows its role with a switch (owner's own browsers only; a non-owner member's role is the member's).
 */
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

const data: Record<string, unknown> = {
  "runtimeTarget.webAccess.status": { enabled: true },
  "runtimeTarget.webAccess.requests": [],
  "runtimeTarget.webAccess.devices": [
    { deviceId: "d1", label: "Chrome · Mac", lastSeenAt: 1, idleExpiresAt: 2, terminalEnabled: false, memberName: "Илья", memberRole: "owner", role: { preset: "projects" }, revokedAt: null },
    { deviceId: "d2", label: "Safari", lastSeenAt: 1, idleExpiresAt: 2, terminalEnabled: false, memberName: "Аня", memberRole: "member", role: { preset: "owner" }, revokedAt: null },
  ],
}

vi.mock("../../../../lib/trpc", () => {
  const make = (path: string[]): unknown =>
    new Proxy(() => undefined, {
      get: (_t, key: string) => {
        if (key === "useQuery") return () => ({ data: data[path.join(".")], isLoading: false })
        if (key === "useMutation") return () => ({ mutate: () => undefined, isPending: false, data: undefined, variables: undefined })
        if (key === "useUtils") return () => make(["utils"])
        return make([...path, key])
      },
      apply: () => undefined,
    })
  return { trpc: { runtimeTarget: make(["runtimeTarget"]), useUtils: () => make(["utils"]) } }
})

import { TooltipProvider } from "../../../ui/tooltip"
import { WebAccessSection } from "../web-access-section"

describe("WebAccessSection", () => {
  const html = renderToStaticMarkup(<TooltipProvider><WebAccessSection /></TooltipProvider>)

  it("offers a code for myself (owner) and a code for the team with its own role picker", () => {
    expect(html).toContain('data-testid="web-code-self"')
    expect(html).toContain('data-testid="web-code-team"')
    expect(html).toContain('data-testid="web-code-team-role"')
    expect(html).toContain("Для себя")
    expect(html).toContain("Для команды")
    expect(html.indexOf("web-code-self")).toBeLessThan(html.indexOf("web-code-team\""))
  })

  it("shows a role switch for an owner's own browser, not for a non-owner member's", () => {
    const row1 = html.slice(html.indexOf('data-device-id="d1"'), html.indexOf('data-device-id="d2"'))
    const row2 = html.slice(html.indexOf('data-device-id="d2"'))
    expect(row1).toContain('data-testid="web-device-role"')
    expect(row2).not.toContain('data-testid="web-device-role"')
  })
})
