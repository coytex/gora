import { describe, expect, it } from "vitest"
import { SESSION_INFO_LIMIT, sessionInfoFor, withSubChatSessionInfo } from "../session-info"

const info = (servers: string[]) => ({ tools: [], plugins: [], skills: [], mcpServers: servers.map((name) => ({ name, status: "connected" as const })) })

describe("session info per sub-chat", () => {
  it("keeps each sub-chat's own session and never answers with another's", () => {
    let map = withSubChatSessionInfo({}, "orders-chat", info(["acme-memory", "context7"]))
    map = withSubChatSessionInfo(map, "helpdesk-chat", info(["gora-subagents", "gora-project"]))
    expect(sessionInfoFor(map, "helpdesk-chat")?.mcpServers.map((s) => s.name)).toEqual(["gora-subagents", "gora-project"])
    expect(sessionInfoFor(map, "orders-chat")?.mcpServers.map((s) => s.name)).toEqual(["acme-memory", "context7"])
    expect(sessionInfoFor(map, "kimi-chat")).toBeNull()
    expect(sessionInfoFor(map, null)).toBeNull()
  })

  it("derives an update from the sub-chat's previous info", () => {
    const map = withSubChatSessionInfo({ a: { ...info(["x"]), tools: ["Read"] } }, "a", (prev) => ({ ...info(["y"]), tools: prev?.tools ?? [] }))
    expect(sessionInfoFor(map, "a")).toMatchObject({ tools: ["Read"], mcpServers: [{ name: "y" }] })
  })

  it("ignores a value from the old single-session format and drops the oldest entries", () => {
    expect(sessionInfoFor(info(["old"]), "mcpServers")).toBeNull()
    let map = {}
    for (let i = 0; i < SESSION_INFO_LIMIT + 5; i++) map = withSubChatSessionInfo(map, `sc-${i}`, info([]), i)
    expect(Object.keys(map)).toHaveLength(SESSION_INFO_LIMIT)
    expect(sessionInfoFor(map, "sc-0")).toBeNull()
    expect(sessionInfoFor(map, `sc-${SESSION_INFO_LIMIT + 4}`)).not.toBeNull()
  })
})
