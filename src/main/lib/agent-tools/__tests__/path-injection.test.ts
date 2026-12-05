/**
 * The managed bin folder reaches every agent engine's environment: Claude,
 * the ACP engines (Kimi and the rest), Codex, and the API agent's shell. A
 * machine without the tools gets its environment back unchanged.
 */
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../../../runtime", () => ({ getRuntime: () => ({ host: { isPackaged: true } }) }))
vi.mock("../../provider-credentials", () => ({ getProviderCredentialService: () => ({ peekSecrets: () => ({}) }) }))

import { buildClaudeEnv, clearClaudeEnvCache } from "../../claude/env"
import { buildAcpProviderEnv, getAcpEngineDefinition } from "../../engines/acp/definitions"
import { buildCodexProviderEnv } from "../../codex-cli"
import { runShell } from "../../openai-compatible/workspace-tools"
import { agentToolsBinDirs, serverToolPaths, withAgentToolsPath } from "../paths"
import { profileBlock } from "../server-target"

let home = ""
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "gora-path-"))
  vi.stubEnv("HOME", home)
  clearClaudeEnvCache()
})
afterEach(async () => {
  vi.unstubAllEnvs()
  clearClaudeEnvCache()
  await rm(home, { recursive: true, force: true })
})

const install = async () => {
  const { bin } = serverToolPaths(home)
  await mkdir(bin, { recursive: true })
  await writeFile(join(bin, "cli-hub"), "#!/bin/sh\necho cli-hub-ok\n")
  await chmod(join(bin, "cli-hub"), 0o755)
  return bin
}
const hasDir = (path: string | undefined, dir: string) => (path ?? "").split(delimiter).includes(dir)

describe("PATH of the agents", () => {
  it("is left alone where nothing is installed", () => {
    const env = { PATH: "/usr/bin" }
    expect(agentToolsBinDirs(home)).toEqual([])
    expect(withAgentToolsPath(env, home)).toBe(env)
  })

  it("carries the bin folder in the Claude environment, last", async () => {
    const bin = await install()
    const env = buildClaudeEnv()
    expect(hasDir(env.PATH, bin)).toBe(true)
    expect(env.PATH!.endsWith(bin)).toBe(true)
  })

  it("carries it in the ACP engines' environment (Kimi, Cursor, …)", async () => {
    const bin = await install()
    const env = buildAcpProviderEnv(getAcpEngineDefinition("kimi"), "", "model")
    expect(hasDir(env.PATH, bin)).toBe(true)
  })

  it("carries it in the Codex environment", async () => {
    const bin = await install()
    expect(hasDir(buildCodexProviderEnv().PATH, bin)).toBe(true)
  })

  it("is found by the API agent's shell, a login shell that rebuilds PATH, through the ~/.profile block", async () => {
    const bin = await install()
    await writeFile(join(home, ".profile"), profileBlock(bin))
    const result = await runShell("cli-hub", home, 20_000)
    expect(result.stdout.trim()).toBe("cli-hub-ok")
  })
})
