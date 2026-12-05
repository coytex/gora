import { spawn } from "node:child_process"
import { describe, expect, it } from "vitest"
import { authenticateAcpAgent, parseAuthMethods, probeAcpAgent, type AcpSpawn } from "../acp-probe"

/** A tiny ACP agent in plain Node that answers over stdio. */
function fakeAgent(behavior: { authed: boolean; authenticateOk?: boolean }): AcpSpawn {
  const script = `
    const readline = require("node:readline")
    let authed = ${behavior.authed}
    const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n")
    console.log("booting agent")
    readline.createInterface({ input: process.stdin }).on("line", (line) => {
      const msg = JSON.parse(line)
      if (msg.method === "initialize") {
        send({ jsonrpc: "2.0", id: msg.id, result: {
          protocolVersion: 1,
          agentInfo: { name: "fake", title: "Fake Agent", version: "1.2.3" },
          authMethods: [
            { id: "oauth", name: "Log in with Browser", description: "OAuth" },
            { id: "login", name: "Terminal login", _meta: { "terminal-auth": { command: "fake", args: ["login"], label: "x" } } },
          ],
        } })
      } else if (msg.method === "session/new") {
        if (authed) send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "s1", models: { availableModels: [{ modelId: "m-1", name: "Model One" }, { name: "no id" }] } } })
        else send({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "Authentication required" } })
      } else if (msg.method === "authenticate") {
        if (${behavior.authenticateOk ?? true}) { authed = true; send({ jsonrpc: "2.0", id: msg.id, result: {} }) }
        else send({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: "Internal error", data: { message: "denied" } } })
      }
    })
  `
  // Under the Electron test runner process.execPath is Electron; keep it in Node mode.
  const env = { PATH: process.env.PATH ?? "", ...(process.env.ELECTRON_RUN_AS_NODE ? { ELECTRON_RUN_AS_NODE: process.env.ELECTRON_RUN_AS_NODE } : {}) }
  return (_command, _args, options) =>
    spawn(process.execPath, ["-e", script], { cwd: options.cwd, env, stdio: ["pipe", "pipe", "pipe"] })
}

const launch = { command: "fake", args: ["acp"], env: {} }

describe("ACP probe", () => {
  it("reports a signed-in agent with its info and auth methods", async () => {
    const result = await probeAcpAgent(launch, { spawn: fakeAgent({ authed: true }), timeoutMs: 5_000 })
    expect(result.ok).toBe(true)
    expect(result.authenticated).toBe(true)
    expect(result.agentName).toBe("Fake Agent")
    expect(result.agentVersion).toBe("1.2.3")
    expect(result.authMethods.map((m) => m.id)).toEqual(["oauth", "login"])
    expect(result.authMethods[1]!.terminal).toEqual({ command: "fake", args: ["login"], env: {} })
    expect(result.models).toEqual([{ modelId: "m-1", name: "Model One" }])
  })

  it("detects that sign-in is needed", async () => {
    const result = await probeAcpAgent(launch, { spawn: fakeAgent({ authed: false }), timeoutMs: 5_000 })
    expect(result.ok).toBe(true)
    expect(result.authenticated).toBe(false)
    expect(result.models).toEqual([])
    expect(result.error).toBeNull()
  })

  it("surfaces a process that cannot start", async () => {
    const result = await probeAcpAgent(
      { command: "/definitely/missing/agent", args: [], env: { PATH: "" } },
      { timeoutMs: 5_000 },
    )
    expect(result.ok).toBe(false)
    expect(result.error).toBeTruthy()
  })

  it("runs ACP authenticate", async () => {
    expect(await authenticateAcpAgent(launch, "oauth", { spawn: fakeAgent({ authed: false }) })).toEqual({ ok: true, error: null })
    const denied = await authenticateAcpAgent(launch, "oauth", { spawn: fakeAgent({ authed: false, authenticateOk: false }) })
    expect(denied.ok).toBe(false)
    expect(denied.error).toBe("Internal error: denied")
  })

  it("maps terminal-type auth methods onto the agent command", () => {
    const methods = parseAuthMethods(
      [{ id: "t", name: "", type: "terminal", args: ["--login"], env: { A: "1", B: 2 } }, { name: "no id" }],
      "/usr/bin/agent",
    )
    expect(methods).toEqual([
      { id: "t", name: "t", description: null, terminal: { command: "/usr/bin/agent", args: ["--login"], env: { A: "1" } } },
    ])
  })
})
