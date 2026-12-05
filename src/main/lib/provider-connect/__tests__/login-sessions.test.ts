import { afterEach, describe, expect, it, vi } from "vitest"
import { LoginSessionManager, type PtyLike } from "../login-sessions"

class FakePty implements PtyLike {
  dataListeners: Array<(data: string) => void> = []
  exitListeners: Array<(event: { exitCode: number }) => void> = []
  written: string[] = []
  killed = false
  onData(listener: (data: string) => void) {
    this.dataListeners.push(listener)
  }
  onExit(listener: (event: { exitCode: number }) => void) {
    this.exitListeners.push(listener)
  }
  write(data: string) {
    this.written.push(data)
  }
  kill() {
    this.killed = true
  }
  emit(data: string) {
    for (const listener of this.dataListeners) listener(data)
  }
  exit(exitCode: number) {
    for (const listener of this.exitListeners) listener({ exitCode })
  }
}

function setup() {
  const ptys: FakePty[] = []
  const opened: string[] = []
  const manager = new LoginSessionManager({
    spawn: () => {
      const pty = new FakePty()
      ptys.push(pty)
      return pty
    },
    openExternal: (url) => {
      opened.push(url)
    },
  })
  return { manager, ptys, opened }
}

const base = {
  kind: "test",
  providerKey: "claude-code",
  title: "Sign in",
  command: "claude",
  args: ["setup-token"],
  env: {},
  cwd: "/tmp",
}

afterEach(() => {
  vi.useRealTimers()
})

describe("LoginSessionManager", () => {
  it("captures URLs, forwards input and completes when detect fires", async () => {
    const { manager, ptys } = setup()
    const stored: string[] = []
    const onSuccess = vi.fn()
    const view = manager.start({
      ...base,
      detect: ({ text }) => text.match(/sk-ant-oat01-\w+/)?.[0] ?? null,
      onComplete: (token) => {
        stored.push(token)
      },
      onSuccess,
    })
    const pty = ptys[0]!
    pty.emit("Browser didn't open? https://claude.com/cai/oauth/authorize?x=1\n")
    expect(manager.get(view.id)?.urls).toEqual(["https://claude.com/cai/oauth/authorize?x=1"])

    expect(manager.sendInput(view.id, "code#state")).toBe(true)
    expect(pty.written[0]).toBe("code#state")

    pty.emit("Your token:\nsk-ant-oat01-abcdef\n")
    await vi.waitFor(() => expect(manager.get(view.id)?.state).toBe("success"))
    expect(stored).toEqual(["sk-ant-oat01-abcdef"])
    expect(pty.killed).toBe(true)
    expect(onSuccess).toHaveBeenCalledOnce()
  })

  it("uses the exit code when no detector is given", async () => {
    const { manager, ptys } = setup()
    const ok = manager.start({ ...base, providerKey: "kimi" })
    ptys[0]!.exit(0)
    await vi.waitFor(() => expect(manager.get(ok.id)?.state).toBe("success"))

    const bad = manager.start({ ...base, providerKey: "kimi" })
    ptys[1]!.emit("Error: device code expired\n")
    ptys[1]!.exit(1)
    await vi.waitFor(() => expect(manager.get(bad.id)?.state).toBe("error"))
    expect(manager.get(bad.id)?.error).toBe("Error: device code expired")
  })

  it("lets onExit decide and report a readable error", async () => {
    const { manager, ptys } = setup()
    const view = manager.start({ ...base, onExit: () => "legacy CLI" })
    ptys[0]!.exit(2)
    await vi.waitFor(() => expect(manager.get(view.id)?.error).toBe("legacy CLI"))
  })

  it("replaces a running attempt for the same provider and supports cancel", () => {
    const { manager, ptys } = setup()
    const first = manager.start(base)
    const second = manager.start(base)
    expect(manager.get(first.id)?.state).toBe("cancelled")
    expect(ptys[0]!.killed).toBe(true)
    expect(manager.latestFor("claude-code")?.id).toBe(second.id)
    expect(manager.cancel(second.id)).toBe(true)
    expect(manager.get(second.id)?.state).toBe("cancelled")
    expect(manager.sendInput(second.id, "late")).toBe(false)
  })

  it("opens the first URL once when asked", () => {
    const { manager, ptys, opened } = setup()
    manager.start({ ...base, openFirstUrl: true })
    ptys[0]!.emit("go to https://a.example/x\n")
    ptys[0]!.emit("or https://b.example/y\n")
    expect(opened).toEqual(["https://a.example/x"])
  })

  it("times out", () => {
    vi.useFakeTimers()
    const { manager } = setup()
    const view = manager.start({ ...base, timeoutMs: 1_000 })
    vi.advanceTimersByTime(1_001)
    expect(manager.get(view.id)?.state).toBe("error")
  })

  it("reports a spawn failure as an error session", () => {
    const manager = new LoginSessionManager({
      spawn: () => {
        throw new Error("ENOENT")
      },
      openExternal: () => undefined,
    })
    const view = manager.start(base)
    expect(view.state).toBe("error")
    expect(view.error).toContain("ENOENT")
  })
})

describe("LoginSessionManager errors", () => {
  it("fails fast when detectError matches output while the CLI keeps waiting", () => {
    const { manager, ptys } = setup()
    const view = manager.start({ ...base, detectError: ({ text }) => (text.includes("OAuth error") ? "bad code" : null) })
    ptys[0]!.emit("OAuth error: Request failed with status code 400\n")
    expect(manager.get(view.id)?.state).toBe("error")
    expect(manager.get(view.id)?.error).toBe("bad code")
    expect(ptys[0]!.killed).toBe(true)
  })
})
