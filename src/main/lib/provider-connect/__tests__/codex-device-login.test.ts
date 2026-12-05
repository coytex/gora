/**
 * `codex login --device-auth` as a login session (fake PTY, no CLI): the
 * verification URL and the one-time code are published for the device, the
 * success line / exit 0 completes the session only after `codex login status`
 * confirms a ChatGPT login, and failures carry a readable reason.
 */
import { describe, expect, it, vi } from "vitest"
import { CODEX_DEVICE_LOGIN_ARGS, codexDeviceLoginError, codexDeviceLoginSessionOptions, detectCodexDeviceLoginSuccess } from "../codex-device-login"
import { fakeLoginSessions } from "./fake-pty"

const DEVICE_OUTPUT =
  "\nFollow these steps to sign in with ChatGPT using device code authorization:\n\n" +
  "1. Open this link in your browser and sign in to your account\n   https://auth.openai.com/codex/device\n\n" +
  "2. Enter this one-time code \n   ABCD-EFGHI\n\n"

function start(harness: ReturnType<typeof fakeLoginSessions>, checkLoggedIn: () => Promise<boolean>, onSuccess = vi.fn()) {
  const view = harness.manager.start(
    codexDeviceLoginSessionOptions({
      command: "/opt/gora/bin/codex",
      env: { PATH: "/usr/bin", HOME: "/srv/gora/profile/home" },
      cwd: "/srv/gora/profile/home",
      checkLoggedIn,
      onSuccess,
    }),
  )
  return { view, onSuccess }
}

describe("codex device-auth session", () => {
  it("spawns `codex login --device-auth`, publishes URL and code, completes on the success line once status confirms", async () => {
    const h = fakeLoginSessions()
    let loggedIn = false
    const checkLoggedIn = vi.fn(async () => loggedIn)
    const { view, onSuccess } = start(h, checkLoggedIn)
    expect(h.spawns[0]).toMatchObject({ command: "/opt/gora/bin/codex", args: [...CODEX_DEVICE_LOGIN_ARGS], cwd: "/srv/gora/profile/home" })
    expect(CODEX_DEVICE_LOGIN_ARGS).toEqual(["login", "--device-auth"])

    const pty = h.ptys[0]!
    pty.emit(DEVICE_OUTPUT)
    const running = h.manager.get(view.id)!
    expect(running.state).toBe("running")
    expect(running.urls).toEqual(["https://auth.openai.com/codex/device"])
    expect(running.deviceCode).toBe("ABCD-EFGHI")
    // Nothing is opened by the runtime that owns the session: the device does that.
    expect(h.opened).toEqual([])
    expect(checkLoggedIn).not.toHaveBeenCalled()

    loggedIn = true
    pty.emit("Successfully logged in\n")
    await vi.waitFor(() => expect(h.manager.get(view.id)?.state).toBe("success"))
    expect(checkLoggedIn).toHaveBeenCalledOnce()
    expect(onSuccess).toHaveBeenCalledOnce()
    expect(pty.killed).toBe(true)
    // The process exiting afterwards changes nothing.
    pty.exit(0)
    expect(h.manager.get(view.id)?.state).toBe("success")
    expect(h.manager.get(view.id)?.error).toBeNull()
  })

  it("exit 0 without the success line still needs `codex login status` to confirm", async () => {
    const h = fakeLoginSessions()
    const { view } = start(h, async () => true)
    h.ptys[0]!.emit(DEVICE_OUTPUT)
    h.ptys[0]!.exit(0)
    await vi.waitFor(() => expect(h.manager.get(view.id)?.state).toBe("success"))

    const h2 = fakeLoginSessions()
    const { view: v2 } = start(h2, async () => false)
    h2.ptys[0]!.emit("Successfully logged in\n")
    await vi.waitFor(() => expect(h2.manager.get(v2.id)?.state).toBe("error"))
    expect(h2.manager.get(v2.id)?.error).toContain("codex login status")
  })

  it("maps failures to readable reasons", async () => {
    const h = fakeLoginSessions()
    const { view } = start(h, async () => false)
    h.ptys[0]!.emit(`${DEVICE_OUTPUT}device auth timed out after 15 minutes\n`)
    h.ptys[0]!.exit(1)
    await vi.waitFor(() => expect(h.manager.get(view.id)?.state).toBe("error"))
    expect(h.manager.get(view.id)?.error).toBe("The one-time code expired before it was entered. Start again.")

    expect(codexDeviceLoginError("error: device code login is not enabled for this Codex server. Use the browser login.", 1)).toContain("not enabled")
    expect(codexDeviceLoginError("error: unexpected argument '--device-auth' found", 2)).toContain("0.160")
    expect(codexDeviceLoginError(`${DEVICE_OUTPUT}Error: network unreachable\n`, 1)).toBe("Error: network unreachable")
    expect(codexDeviceLoginError("", 7)).toBe("Codex sign-in ended (code 7).")
    expect(detectCodexDeviceLoginSuccess("Successfully logged in")).toBe(true)
    expect(detectCodexDeviceLoginSuccess(DEVICE_OUTPUT)).toBe(false)
  })

  it("cancel kills the PTY and a new attempt replaces a running one", () => {
    const h = fakeLoginSessions()
    const { view } = start(h, async () => true)
    const second = start(h, async () => true)
    expect(h.manager.get(view.id)?.state).toBe("cancelled")
    expect(h.ptys[0]!.killed).toBe(true)
    expect(h.manager.cancel(second.view.id)).toBe(true)
    expect(h.ptys[1]!.killed).toBe(true)
  })
})
