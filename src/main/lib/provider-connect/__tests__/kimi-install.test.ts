import { mkdirSync, mkdtempSync, existsSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { getInstallRecipes, manualInstallHint, shellCommandFor } from "../install"
import { detectKimiCliState, kimiApiKeyEnv, signOutKimiCli } from "../kimi"

const fixtureRoots: string[] = []
afterEach(() => {
  for (const root of fixtureRoots.splice(0)) rmSync(root, {recursive:true,force:true})
})

describe("Kimi CLI state", () => {
  it("finds the binary and OAuth credentials under KIMI_CODE_HOME, and signs out", () => {
    const root = mkdtempSync(join(tmpdir(), "kimi-test-"))
    fixtureRoots.push(root)
    const bin = join(root, "bin")
    const home = join(root, "home")
    mkdirSync(bin)
    mkdirSync(join(home, "credentials"), { recursive: true })
    writeFileSync(join(bin, "kimi"), "#!/bin/sh\n", { mode: 0o755 })
    const env = { PATH: bin, KIMI_CODE_HOME: home }

    expect(detectKimiCliState(env).installed).toBe(true)
    expect(detectKimiCliState(env).home).toBe(home)

    writeFileSync(join(home, "credentials", "kimi-code.json"), "{}")
    expect(detectKimiCliState(env).loggedIn).toBe(false)
    writeFileSync(join(home, "credentials", "kimi-code.json"), JSON.stringify({access_token:"synthetic-token",refresh_token:"synthetic-refresh"}))
    writeFileSync(join(home, "credentials", "kimi-code.json"), JSON.stringify({access_token:"expired",expires_at:1}))
    expect(detectKimiCliState(env).loggedIn).toBe(false)
    writeFileSync(join(home, "credentials", "kimi-code.json"), JSON.stringify({access_token:"expired",refresh_token:"synthetic-refresh",expires_at:1}))
    writeFileSync(join(home, "config.toml"), "")
    expect(detectKimiCliState(env).loggedIn).toBe(true)

    expect(signOutKimiCli(env)).toEqual({ removed: 1 })
    expect(existsSync(join(home, "config.toml"))).toBe(true)
  })

  it("finds the official home/bin install when GUI PATH omits shell startup paths", () => {
    const home=mkdtempSync(join(tmpdir(), "kimi-gui-path-"))
    try {
      mkdirSync(join(home,"bin"))
      writeFileSync(join(home,"bin","kimi"),"#!/bin/sh\n",{mode:0o755})
      const state=detectKimiCliState({PATH:"/usr/bin:/bin",KIMI_CODE_HOME:home})
      expect(state.binaryPath).toBe(join(home,"bin","kimi"))
      expect(state.installed).toBe(true)
    } finally { rmSync(home,{recursive:true,force:true}) }
  })

  it("passes a Moonshot key as per-process KIMI_MODEL_* env", () => {
    expect(kimiApiKeyEnv(undefined)).toEqual({})
    expect(
      kimiApiKeyEnv({ apiKey: "sk-1", model: "kimi-k2-turbo-preview", baseUrl: "https://api.moonshot.ai/v1" }),
    ).toEqual({
      KIMI_MODEL_PROVIDER_TYPE: "kimi",
      KIMI_MODEL_NAME: "kimi-k2-turbo-preview",
      KIMI_MODEL_API_KEY: "sk-1",
      KIMI_MODEL_BASE_URL: "https://api.moonshot.ai/v1",
    })
  })
})

describe("install recipes", () => {
  const all = { brew: true, npm: true, uv: true, curl: true, platform: "darwin" as const }

  it("offers only what this computer can run", () => {
    expect(getInstallRecipes("kimi", all).map((r) => r.via)).toEqual(["brew", "npm", "script"])
    expect(getInstallRecipes("kimi", { ...all, brew: false, curl: false }).map((r) => r.via)).toEqual(["npm"])
    expect(getInstallRecipes("kimi", { ...all, platform: "win32", brew: false }).map((r) => r.via)).toEqual(["npm"])
    expect(getInstallRecipes("cursor", { ...all, curl: false })).toEqual([])
  })

  it("turns template install lines into recipes and keeps manual hints", () => {
    expect(getInstallRecipes("template:gemini", all)).toEqual([
      { id: "template-gemini", label: "npm", shell: "npm install -g @google/gemini-cli", via: "npm" },
    ])
    expect(getInstallRecipes("template:claude-acp", all)).toEqual([])
    expect(manualInstallHint("template:goose")).toBe("brew install block-goose-cli")
  })

  it("runs recipes in a login shell", () => {
    const recipe = { id: "x", label: "npm", shell: "npm i -g foo", via: "npm" as const }
    expect(shellCommandFor(recipe, "win32")).toEqual({ command: "cmd.exe", args: ["/d", "/s", "/c", "npm i -g foo"] })
    const unix = shellCommandFor(recipe, "darwin")
    expect(unix.args).toEqual(["-l", "-c", "npm i -g foo"])
  })
})
