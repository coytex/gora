import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { Command } from "../../../components/ui/command"
import { AcpAgentModelList, acpProviderRow } from "./acp-agent-model-list"

const t = (key: string) => key
const models = [
  { id: "grok-build", name: "Grok Build", reasoning: { levels: ["low", "medium", "high"] as const, defaultLevel: "high" as const, ultra: null } },
  { id: "grok-fast", name: "Grok Fast" },
]
const render = (props: Partial<React.ComponentProps<typeof AcpAgentModelList>> = {}) => renderToStaticMarkup(
  <Command><AcpAgentModelList models={models as never} chosen="" defaultModelId="grok-build" loading={false} search="" onSelect={() => {}} {...props} /></Command>,
)

describe("model list of an ACP agent", () => {
  it("lists the agent's own default first (naming the model it is), then the models the agent gave with their levels", () => {
    const html = render()
    expect(html).toContain("Своя модель агента")
    expect(html).toContain("Grok Build")
    expect(html).toContain("Grok Fast")
    expect(html.indexOf("Своя модель агента")).toBeLessThan(html.indexOf("Grok Fast"))
    // The default row says which model that is; a model with levels shows them.
    expect(html).toMatch(/Своя модель агента[\s\S]*Grok Build/)
    expect(html).toContain("Низкий")
  })

  it("marks the picked model only, or the default row when none is picked", () => {
    const rows = (html: string) => Object.fromEntries(html.split('data-value="').slice(1).map((chunk) => [chunk.slice(0, chunk.indexOf('"')), chunk.includes("<svg")]))
    expect(rows(render())).toEqual({ "acp-default": true, "grok-build": false, "grok-fast": false })
    expect(rows(render({ chosen: "grok-fast" }))).toEqual({ "acp-default": false, "grok-build": false, "grok-fast": true })
  })

  it("filters by the search text and hides the default row while searching", () => {
    const html = render({ search: "fast" })
    expect(html).toContain("Grok Fast")
    expect(html).not.toContain("Grok Build")
    expect(html).not.toContain("Своя модель агента")
  })

  it("says so while the agent is still being asked, and when it listed nothing", () => {
    expect(render({ models: [], loading: true })).toContain("Загружаю модели")
    expect(render({ models: [], loading: false })).toContain("Агент пока не назвал свои модели.")
  })
})

describe("provider list row of an ACP agent", () => {
  it("a ready agent has no note and can be picked", () => {
    expect(acpProviderRow({ state: "ready", detail: null, providerId: "acp:grok" }, "claude-code", t)).toEqual({ detail: null, blocked: false, title: undefined })
  })

  it("an agent that is not installed or signed in stays listed with what it needs, and cannot be picked yet", () => {
    expect(acpProviderRow({ state: "not-installed", detail: "Grok is not installed.", providerId: "acp:grok" }, "claude-code", t))
      .toEqual({ detail: "chat.modelSelector.acp.notInstalled", blocked: true, title: "Grok is not installed." })
    expect(acpProviderRow({ state: "signed-out", detail: null, providerId: "qwen" }, "claude-code", t))
      .toMatchObject({ detail: "chat.modelSelector.acp.signedOut", blocked: true })
  })

  it("an unverified sign-in can be picked, with a note; the agent a chat already runs on is never blocked", () => {
    expect(acpProviderRow({ state: "unverified", detail: null, providerId: "acp:antigravity" }, "claude-code", t)).toMatchObject({ detail: "chat.modelSelector.acp.unverified", blocked: false })
    expect(acpProviderRow({ state: "signed-out", detail: null, providerId: "acp:grok" }, "acp:grok", t).blocked).toBe(false)
  })
})
