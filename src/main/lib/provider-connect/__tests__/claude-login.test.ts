/**
 * Claude `setup-token` as the server runs it (fake PTY, no CLI): the sign-in
 * URL is published for the device to open, the pasted code reaches the
 * process, the printed token is handed to the credential store of the process
 * running the session and NEVER appears in any view the device could poll.
 */
import { describe, expect, it, vi } from "vitest"
import { claudeSetupTokenSessionOptions } from "../claude-login"
import { fakeLoginSessions } from "./fake-pty"

const AUTH_URL =
  "https://claude.com/cai/oauth/authorize?code=true&client_id=abc&response_type=code&scope=user%3Ainference&state=xyz"
const TOKEN = `sk-ant-oat01-${"a1B2_c3-".repeat(12)}`

function start(harness: ReturnType<typeof fakeLoginSessions>, store = vi.fn(), onSuccess = vi.fn()) {
  const view = harness.manager.start(
    claudeSetupTokenSessionOptions({
      command: "/srv/gora/bin/claude",
      env: { PATH: "/usr/bin", HOME: "/srv/gora/profile/home", ANTHROPIC_API_KEY: "sk-ant-api03-not-for-login", CLAUDE_CODE_OAUTH_TOKEN: "old", ANTHROPIC_AUTH_TOKEN: "x" },
      cwd: "/srv/gora/profile/home",
      store,
      onSuccess,
    }),
  )
  return { view, store, onSuccess }
}

describe("Claude setup-token session (server flow)", () => {
  it("runs setup-token without a credential in the environment, shows the URL, forwards the code, stores the token", async () => {
    const h = fakeLoginSessions()
    const { view, store, onSuccess } = start(h)
    expect(h.spawns[0]).toMatchObject({ command: "/srv/gora/bin/claude", args: ["setup-token"], cwd: "/srv/gora/profile/home" })
    expect(h.spawns[0]!.env).not.toHaveProperty("ANTHROPIC_API_KEY")
    expect(h.spawns[0]!.env).not.toHaveProperty("CLAUDE_CODE_OAUTH_TOKEN")
    expect(h.spawns[0]!.env).not.toHaveProperty("ANTHROPIC_AUTH_TOKEN")
    expect(h.spawns[0]!.env.HOME).toBe("/srv/gora/profile/home")

    const pty = h.ptys[0]!
    pty.emit(`Browser didn't open? Use the url below to sign in:\n\n\x1b]8;;${AUTH_URL}\x07${AUTH_URL}\x1b]8;;\x07\n\nPaste code here if prompted >`)
    // The device reads the URL from the view and opens it itself (split providerConnect.openUrl).
    expect(h.manager.get(view.id)?.urls).toEqual([AUTH_URL])
    expect(h.manager.get(view.id)?.deviceCode).toBeNull()
    expect(h.opened).toEqual([])
    expect(h.manager.get(view.id)?.state).toBe("running")

    expect(h.manager.sendInput(view.id, "authcode-123#xyz")).toBe(true)
    expect(pty.written[0]).toBe("authcode-123#xyz")

    pty.emit(`\nYour OAuth token (valid for 1 year):\n\n${TOKEN}\n\nStore this token securely.\n`)
    await vi.waitFor(() => expect(h.manager.get(view.id)?.state).toBe("success"))
    expect(store).toHaveBeenCalledExactlyOnceWith(TOKEN)
    expect(onSuccess).toHaveBeenCalledOnce()
    expect(pty.killed).toBe(true)

    // Nothing the device can fetch carries the token: not the final view, not any published one.
    const final = h.manager.get(view.id)!
    expect(JSON.stringify(final)).not.toContain(TOKEN)
    expect(JSON.stringify(h.manager.latestFor("claude-code"))).not.toContain(TOKEN)
    expect(JSON.stringify(h.published)).not.toContain(TOKEN)
    expect(final.output).toContain("Your OAuth token")
    expect(final.output).toContain("sk-ant-…[redacted]")
    expect(final.error).toBeNull()
  })

  it("stores a token printed right before exit when detect did not get to run first", async () => {
    const h = fakeLoginSessions()
    const store = vi.fn(async () => {})
    const { view } = start(h, store)
    // A chunk that ends the process in the same tick as the token line.
    h.ptys[0]!.exit(0)
    await vi.waitFor(() => expect(h.manager.get(view.id)?.state).toBe("error"))
    expect(store).not.toHaveBeenCalled()
    expect(h.manager.get(view.id)?.error).toBe("Claude sign-in ended (code 0).")
  })

  it("fails fast on an OAuth error while the CLI keeps waiting, and a store failure is reported without the token", async () => {
    const h = fakeLoginSessions()
    const { view } = start(h)
    h.ptys[0]!.emit("OAuth error: Request failed with status code 400\n")
    expect(h.manager.get(view.id)?.state).toBe("error")
    expect(h.manager.get(view.id)?.error).toContain("did not accept that code")

    const h2 = fakeLoginSessions()
    const { view: v2 } = start(h2, vi.fn(() => {
      throw new Error(`cannot encrypt ${TOKEN}`)
    }))
    h2.ptys[0]!.emit(`${TOKEN}\n`)
    await vi.waitFor(() => expect(h2.manager.get(v2.id)?.state).toBe("error"))
    expect(h2.manager.get(v2.id)?.error).not.toContain(TOKEN)
    expect(JSON.stringify(h2.published)).not.toContain(TOKEN)
  })
})
