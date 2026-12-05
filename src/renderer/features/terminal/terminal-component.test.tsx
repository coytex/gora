// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { atom, createStore, Provider } from "jotai"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const theme = { resolved: "dark" }
vi.mock("next-themes", () => ({ useTheme: () => ({ resolvedTheme: theme.resolved }) }))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock("@xterm/xterm/css/xterm.css", () => ({}))
vi.mock("@xterm/addon-search", () => ({ SearchAddon: class { clearDecorations() {} } }))
vi.mock("../../lib/atoms", async () => ({
  fullThemeDataAtom: atom(null),
  terminalPredictiveEchoAtom: atom("off"),
}))
vi.mock("./config", () => ({ getTerminalTheme: () => ({}), getTerminalThemeFromVSCode: () => ({}) }))
vi.mock("../../lib/i18n", () => ({ translate: (key: string) => key, useT: () => (key: string) => key }))

// What the terminal talks to
const stream: { input: unknown; options: { onData: (e: unknown) => void; onError: (e: Error) => void; onStarted?: () => void } | null } = { input: null, options: null }
const client = {
  write: vi.fn(async (_input: { paneId: string; data: string }) => undefined as unknown),
  resize: vi.fn(async (_input: unknown) => undefined),
  ack: vi.fn(async (_input: unknown) => undefined),
  detach: vi.fn(async (_input: unknown) => undefined),
  clearScrollback: vi.fn(async (_input: unknown) => undefined),
  createOrAttach: vi.fn(async (_input: unknown) => ({ scrollback: "", serializedState: "", offset: 0 }) as { scrollback: string; serializedState: string; offset: number }),
}
vi.mock("../../lib/trpc", () => ({
  trpc: { terminal: { stream: { useSubscription: (input: unknown, options: never) => { stream.input = input; stream.options = options } } } },
  trpcClient: {
    terminal: {
      write: { mutate: (input: { paneId: string; data: string }) => client.write(input) },
      resize: { mutate: (input: unknown) => client.resize(input) },
      ack: { query: (input: unknown) => client.ack(input) },
      detach: { mutate: (input: unknown) => client.detach(input) },
      clearScrollback: { mutate: (input: unknown) => client.clearScrollback(input) },
      createOrAttach: { mutate: (input: unknown) => client.createOrAttach(input) },
    },
  },
}))

// xterm is replaced by a recorder; helpers' DOM wiring by hooks the test can fire
const fake = {
  written: [] as string[],
  onData: null as null | ((data: string) => void),
  onResize: null as null | ((cols: number, rows: number) => void),
  xterm: null as unknown,
  /** When set, write callbacks wait here (the real xterm parses asynchronously). */
  hold: false,
  held: [] as Array<() => void>,
}
const created = vi.fn()
vi.mock("./helpers", () => ({
  getDefaultTerminalBg: () => "#000",
  createTerminalInstance: () => {
    created()
    const xterm = {
      cols: 80,
      rows: 24,
      buffer: { active: { type: "normal", cursorX: 0, cursorY: 0, baseY: 0, getLine: () => undefined } },
      write: (data: string, cb?: () => void) => {
        fake.written.push(data)
        if (fake.hold && cb) fake.held.push(cb)
        else cb?.()
      },
      clear: vi.fn(),
      focus: vi.fn(),
      dispose: vi.fn(),
      loadAddon: vi.fn(),
      onData: (cb: (data: string) => void) => {
        fake.onData = cb
        return { dispose: () => {} }
      },
      onKey: () => ({ dispose: () => {} }),
      options: {},
    }
    fake.xterm = xterm
    return { xterm, fitAddon: {}, cleanup: () => {} }
  },
  setupClickToMoveCursor: () => () => {},
  setupContextMenuHandler: () => () => {},
  setupFocusListener: () => () => {},
  setupKeyboardHandler: () => () => {},
  setupPasteHandler: () => () => {},
  setupResizeHandlers: (_c: unknown, _x: unknown, _f: unknown, onResize: (cols: number, rows: number) => void) => {
    fake.onResize = onResize
    return () => {}
  },
}))

const perf = vi.hoisted(() => ({
  markTerminalEcho: vi.fn(),
  recordTerminalPaint: vi.fn(),
  recordTerminalPredict: vi.fn(),
  recordTerminalOpen: vi.fn(),
  recordTerminalRenderer: vi.fn(),
}))
vi.mock("../../lib/perf/perf-log", () => perf)
import { ATTACH_HISTORY_CHARS, Terminal } from "./terminal"

let root: Root | null = null
async function mount() {
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(<Provider store={createStore()}><Terminal paneId="pane-1" cwd="/tmp" /></Provider>))
  await act(async () => {})
}
const text = () => fake.written.join("")
const emit = (event: unknown) => act(async () => stream.options!.onData(event))

beforeEach(() => {
  theme.resolved = "dark"
  fake.written = []
  fake.hold = false
  fake.held = []
  for (const fn of Object.values(client)) fn.mockClear()
  client.createOrAttach.mockImplementation(async () => ({ scrollback: "", serializedState: "", offset: 0 }))
  client.write.mockImplementation(async () => undefined)
  created.mockClear()
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

describe("Terminal", () => {
  it("subscribes with the plain pane id, the only input an older server accepts", async () => {
    await mount()
    expect(stream.input).toBe("pane-1")
  })

  it("does not send xterm's answers to terminal queries in the replayed history to the shell", async () => {
    client.createOrAttach.mockImplementation(async () => {
      fake.hold = true
      return { scrollback: "old \x1b[6n\x1b[c output", serializedState: "", offset: 20 }
    })
    await mount()
    // xterm is still parsing the history: it answers the old queries through onData
    await act(async () => {
      fake.onData!("\x1b[24;3R")
      fake.onData!("\x1b[?1;2c")
    })
    await act(async () => new Promise((r) => setTimeout(r, 20)))
    expect(client.write).not.toHaveBeenCalled()
    // parsing is done: typing reaches the shell again
    fake.hold = false
    await act(async () => fake.held.splice(0).forEach((cb) => cb()))
    await act(async () => fake.onData!("l"))
    await vi.waitFor(() => expect(client.write.mock.calls.map((c) => c[0].data)).toEqual(["l"]))
  })

  it("asks the server for a bounded history on attach", async () => {
    await mount()
    expect(client.createOrAttach.mock.calls[0]![0]).toMatchObject({ paneId: "pane-1", historyChars: ATTACH_HISTORY_CHARS })
    expect(ATTACH_HISTORY_CHARS).toBeLessThan(1_000_000)
  })

  it("keeps a key typed while the history is replayed and sends it when the replay is done, but not xterm's answers", async () => {
    client.createOrAttach.mockImplementation(async () => {
      fake.hold = true
      return { scrollback: "old \x1b[6n output", serializedState: "", offset: 20 }
    })
    await mount()
    const container = document.body.querySelector('[role="application"]')!.lastElementChild as HTMLElement
    await act(async () => {
      // xterm's answer to a query in the history: no key went down
      fake.onData!("\x1b[24;3R")
      // the user types: the keydown comes first, then xterm's onData
      container.dispatchEvent(new KeyboardEvent("keydown", { key: "l", bubbles: true }))
      fake.onData!("l")
    })
    await act(async () => new Promise((r) => setTimeout(r, 20)))
    expect(client.write).not.toHaveBeenCalled()
    fake.hold = false
    await act(async () => fake.held.splice(0).forEach((cb) => cb()))
    await vi.waitFor(() => expect(client.write.mock.calls.map((c) => c[0].data)).toEqual(["l"]))
  })

  it("retries a resize that failed: the next event with the same size is sent again", async () => {
    await mount()
    client.resize.mockImplementationOnce(async () => {
      throw new Error("offline")
    })
    fake.onResize!(120, 40)
    await act(async () => new Promise((r) => setTimeout(r, 10)))
    fake.onResize!(120, 40)
    expect(client.resize.mock.calls).toEqual([
      [{ paneId: "pane-1", cols: 120, rows: 40 }],
      [{ paneId: "pane-1", cols: 120, rows: 40 }],
    ])
    await act(async () => new Promise((r) => setTimeout(r, 10)))
    fake.onResize!(120, 40)
    expect(client.resize).toHaveBeenCalledTimes(2)
  })

  it("sends keys through the vanilla client, not a React mutation", async () => {
    await mount()
    expect(client.createOrAttach).toHaveBeenCalledTimes(1)
    await act(async () => fake.onData!("l"))
    await act(async () => fake.onData!("s"))
    await vi.waitFor(() => expect(client.write.mock.calls.map((c) => c[0].data).join("")).toBe("ls"))
    expect(client.write.mock.calls.every((c) => c[0].paneId === "pane-1")).toBe(true)
  })

  it("reports keystroke-to-echo latency to the perf log once per key, not for later output", async () => {
    perf.markTerminalEcho.mockClear()
    await mount()
    await act(async () => fake.onData!("l"))
    await vi.waitFor(() => expect(client.write).toHaveBeenCalled())
    await emit({ type: "data", data: "l", end: 1 })
    await emit({ type: "data", data: "more output", end: 12 })
    expect(perf.markTerminalEcho).toHaveBeenCalledTimes(1)
    expect(typeof perf.markTerminalEcho.mock.calls[0][0]).toBe("number")
  })

  it("replays the server scrollback and drops stream chunks the snapshot already holds", async () => {
    client.createOrAttach.mockImplementation(async () => {
      // chunks reach the renderer before the attach answered
      stream.options!.onData({ type: "data", data: "old1", end: 4 })
      stream.options!.onData({ type: "data", data: "XYnew", end: 9 })
      return { scrollback: "old1XY", serializedState: "old1XY", offset: 6 }
    })
    await mount()
    await vi.waitFor(() => expect(text()).toContain("old1XY"))
    expect(text()).toBe("old1XYnew")
    await emit({ type: "data", data: "live", end: 13 })
    expect(text()).toBe("old1XYnewlive")
  })

  it("acknowledges received output every 50,000 characters so the server can brake a flood", async () => {
    await mount()
    await emit({ type: "data", data: "x".repeat(30_000), end: 30_000 })
    expect(client.ack).not.toHaveBeenCalled()
    await emit({ type: "data", data: "x".repeat(30_000), end: 60_000 })
    expect(client.ack.mock.calls).toEqual([[{ paneId: "pane-1", end: 60_000 }]])
    await emit({ type: "data", data: "x".repeat(10_000), end: 70_000 })
    expect(client.ack).toHaveBeenCalledTimes(1)
    await emit({ type: "data", data: "x".repeat(50_000), end: 120_000 })
    expect(client.ack.mock.calls.at(-1)).toEqual([{ paneId: "pane-1", end: 120_000 }])
  })

  it("restarts by itself on «gone» (server restarted), printing one notice, but ignores it during start-up", async () => {
    await mount()
    expect(client.createOrAttach).toHaveBeenCalledTimes(1)
    await emit({ type: "gone" })
    await vi.waitFor(() => expect(client.createOrAttach).toHaveBeenCalledTimes(2))
    expect(text()).toContain("shell.terminal.notice.restarted")
    expect(text().match(/notice\.restarted/g)).toHaveLength(1)
    // output of the new shell reaches the screen
    await emit({ type: "data", data: "$ ", end: 2 })
    expect(text()).toContain("$ ")
  })

  it("does not restart on a «gone» that arrives before the first attach answered", async () => {
    let release!: () => void
    client.createOrAttach.mockImplementation(() => new Promise((resolve) => { release = () => resolve({ scrollback: "", serializedState: "", offset: 0 }) }))
    await mount()
    await emit({ type: "gone" })
    expect(client.createOrAttach).toHaveBeenCalledTimes(1)
    await act(async () => release())
  })

  it("restarts once and resends the keys when the server no longer has the session", async () => {
    await mount()
    client.write.mockImplementationOnce(async () => {
      throw new Error("Terminal session pane-1 not found or not alive")
    })
    await act(async () => fake.onData!("pwd\r"))
    await vi.waitFor(() => expect(client.createOrAttach).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(client.write.mock.calls.map((c) => c[0].data)).toEqual(["pwd\r", "pwd\r"]))
    expect(text()).toContain("shell.terminal.notice.restarted")
  })

  it("does not loop when every write keeps failing", async () => {
    await mount()
    client.write.mockImplementation(async () => {
      throw new Error("Terminal session pane-1 not found or not alive")
    })
    await act(async () => fake.onData!("a"))
    await vi.waitFor(() => expect(client.createOrAttach).toHaveBeenCalledTimes(2))
    await act(async () => fake.onData!("b"))
    await act(async () => new Promise((r) => setTimeout(r, 50)))
    expect(client.createOrAttach).toHaveBeenCalledTimes(2)
  })

  it("prints one notice while the server is unreachable and does not restart", async () => {
    await mount()
    client.write.mockImplementation(async () => {
      throw Object.assign(new Error("The Gora server is unreachable"), { data: { cause: "SERVER_OFFLINE" } })
    })
    await act(async () => fake.onData!("a"))
    await act(async () => new Promise((r) => setTimeout(r, 10)))
    await act(async () => fake.onData!("b"))
    await act(async () => new Promise((r) => setTimeout(r, 10)))
    expect(text().match(/notice\.offline/g)).toHaveLength(1)
    expect(client.createOrAttach).toHaveBeenCalledTimes(1)
  })

  it("keeps keys the unreachable server rejected and sends them once when the stream starts again", async () => {
    await mount()
    client.write.mockImplementationOnce(async () => {
      throw Object.assign(new Error("WebSocket closed"), { data: { cause: "SERVER_OFFLINE" } })
    })
    await act(async () => fake.onData!("ls\r"))
    await act(async () => new Promise((r) => setTimeout(r, 10)))
    expect(client.write).toHaveBeenCalledTimes(1)
    await act(async () => stream.options!.onStarted!())
    await vi.waitFor(() => expect(client.write.mock.calls.map((c) => c[0].data)).toEqual(["ls\r", "ls\r"]))
    // Nothing is held any more: another start sends nothing.
    await act(async () => stream.options!.onStarted!())
    await act(async () => new Promise((r) => setTimeout(r, 10)))
    expect(client.write).toHaveBeenCalledTimes(2)
  })

  it("sends keys held during an outage before the key typed after the link is back, in typed order", async () => {
    await mount()
    client.write.mockImplementationOnce(async () => {
      throw Object.assign(new Error("WebSocket closed"), { data: { cause: "SERVER_OFFLINE" } })
    })
    await act(async () => fake.onData!("c"))
    await act(async () => new Promise((r) => setTimeout(r, 10)))
    await act(async () => fake.onData!("e"))
    await act(async () => new Promise((r) => setTimeout(r, 10)))
    expect(client.write.mock.calls.map((c) => c[0].data)).toEqual(["c", "ce"])
  })

  it("probes the connection while keys are held and sends them without waiting for output", async () => {
    await mount()
    client.write.mockImplementationOnce(async () => {
      throw Object.assign(new Error("WebSocket closed"), { data: { cause: "SERVER_OFFLINE" } })
    })
    await act(async () => fake.onData!("ls\r"))
    await act(async () => new Promise((r) => setTimeout(r, 10)))
    expect(client.write).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(client.write.mock.calls.map((c) => c[0].data)).toEqual(["ls\r", "ls\r"]), { timeout: 3000 })
  })

  it("drops held keys with a notice when the one retry fails as well", async () => {
    await mount()
    client.write.mockImplementation(async () => {
      throw Object.assign(new Error("The Gora server is unreachable"), { data: { cause: "SERVER_OFFLINE" } })
    })
    await act(async () => fake.onData!("x"))
    await act(async () => new Promise((r) => setTimeout(r, 10)))
    await act(async () => stream.options!.onStarted!())
    await act(async () => new Promise((r) => setTimeout(r, 10)))
    await act(async () => stream.options!.onStarted!())
    await act(async () => new Promise((r) => setTimeout(r, 10)))
    expect(client.write).toHaveBeenCalledTimes(2)
    expect(text()).toContain("notice.inputFailed")
  })

  it("sends a resize only when the columns or rows changed", async () => {
    await mount()
    fake.onResize!(80, 24)
    expect(client.resize).not.toHaveBeenCalled()
    fake.onResize!(100, 30)
    fake.onResize!(100, 30)
    expect(client.resize.mock.calls).toEqual([[{ paneId: "pane-1", cols: 100, rows: 30 }]])
    fake.onResize!(80, 24)
    expect(client.resize).toHaveBeenCalledTimes(2)
  })

  it("keeps the terminal when the theme changes, and detaches without uploading a buffer on unmount", async () => {
    await mount()
    expect(created).toHaveBeenCalledTimes(1)
    theme.resolved = "light"
    await act(async () => root!.render(<Provider store={createStore()}><Terminal paneId="pane-1" cwd="/tmp" /></Provider>))
    expect(created).toHaveBeenCalledTimes(1)
    await act(async () => root!.unmount())
    root = null
    expect(client.detach).toHaveBeenCalledWith({ paneId: "pane-1" })
  })
})
