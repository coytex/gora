import { describe, expect, it, vi } from "vitest"

vi.mock("../../custom-acp-agents", () => ({
  resolveCustomAcpAgent: (providerId: string) => ({
    providerId, label: "Qwen 3.8 · Qwen Code", command: "/usr/bin/qwen",
    args: ["--acp", "--auth-type", "openai", "--openai-base-url", "http://qwen38:8080/v1"],
    env: { OPENAI_API_KEY: "local", OPENAI_BASE_URL: "http://qwen38:8080/v1" },
    model: "qwen3.8-27b", local: { baseUrl: "http://qwen38:8080/v1" },
  }),
}))
vi.mock("../../agent-mcp/builtin-servers", () => ({ getBuiltinMcpServersForAcp: () => [] }))
vi.mock("../../claude/env", () => ({ getClaudeShellEnvironment: () => ({}) }))

import { engineHooks, getAcpEngineDefinition, resolveAcpLaunch, resolveAcpModel } from "./definitions"

describe("a local model connection through Qwen Code", () => {
  it("launches with the task's model and keys the provider process on it", async () => {
    const launch = (model: string) => resolveAcpLaunch({ engine: "acp:local-qwen38", cwd: "/tmp", model, secrets: {} as any, sessionName: "s" })
    const fast = await launch("qwen3.8-27b-fast")
    expect(fast.command).toBe("/usr/bin/qwen")
    expect(fast.args.slice(-2)).toEqual(["--model", "qwen3.8-27b-fast"])
    expect(fast.env.OPENAI_MODEL).toBe("qwen3.8-27b-fast")
    const plain = await launch("")
    expect(plain.args.slice(-2)).toEqual(["--model", "qwen3.8-27b"])
    expect(plain.fingerprint).not.toBe(fast.fingerprint)
  })

  it("resolves the default model and a child's explicit one", () => {
    expect(resolveAcpModel("acp:local-qwen38", undefined, {} as any)).toEqual({ resolvedModel: "qwen3.8-27b", engineModelId: "qwen3.8-27b" })
    expect(engineHooks.childModelId(getAcpEngineDefinition("acp:local-qwen38"), "qwen3.8-27b-fast")).toBe("qwen3.8-27b-fast")
  })
})
