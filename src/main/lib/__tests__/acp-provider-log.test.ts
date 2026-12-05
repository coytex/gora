/**
 * The ACP provider library's "authMethodId is not configured" warning: once
 * per process and without its JSON dump (it was 88 % of the server log).
 */
import { describe, expect, it } from "vitest"
import { installAcpProviderLogFilter } from "../acp-provider-log"

// The library's own call: a message plus the pretty-printed auth methods.
const WARNING = '[acp-ai-provider] Warning: authMethodId is not configured. Lazy auth will default to the first auth method "api-key".'
const DUMP = JSON.stringify([{ id: "api-key", name: "API Key" }, { id: "chat-gpt", name: "ChatGPT" }], null, 2)

function fakeConsole() {
  const lines: unknown[][] = []
  return { lines, target: { log: (...args: unknown[]) => { lines.push(args) } } }
}

describe("ACP provider log filter", () => {
  it("prints the authMethodId warning once per process and drops the JSON dump", () => {
    const { lines, target } = fakeConsole()
    installAcpProviderLogFilter(target)
    for (let i = 0; i < 5; i += 1) target.log(WARNING, DUMP)
    expect(lines).toEqual([[WARNING]])
  })

  it("leaves every other line alone, with all its arguments", () => {
    const { lines, target } = fakeConsole()
    installAcpProviderLogFilter(target)
    target.log("[acp-ai-provider] Lazy auth enabled with authMethodId=\"api-key\".")
    target.log("[runs] start", { runId: "r1" }, 3)
    target.log('[acp-ai-provider] Warning: authMethodId "x" is not in initialize.authMethods.', DUMP)
    expect(lines).toHaveLength(3)
    expect(lines[1]).toEqual(["[runs] start", { runId: "r1" }, 3])
    expect(lines[2]![1]).toBe(DUMP)
  })

  it("is installed once per console and can be removed", () => {
    const { lines, target } = fakeConsole()
    const original = target.log
    const remove = installAcpProviderLogFilter(target)
    const wrapped = target.log
    installAcpProviderLogFilter(target)
    expect(target.log).toBe(wrapped)
    remove()
    expect(target.log).toBe(original)
    target.log(WARNING, DUMP)
    target.log(WARNING, DUMP)
    expect(lines).toHaveLength(2)
  })
})
