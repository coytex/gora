/**
 * Keystroke-to-echo latency over a tunnel-like link, through the real code path: main-process client
 * (src/main/server-connection/client.ts) -> delaying TCP proxy -> real server http/ws handlers -> terminal router ->
 * real node-pty. "before" = every keystroke as its own HTTP POST (the old split link, WS_MUTATION_PATHS emptied),
 * "after" = keystrokes over the open WebSocket. The proxy delays each direction by RTT/2, opens every new connection
 * with one extra round trip (an ssh channel open) and, like ssh, pushes back on the sender when the link is slow.
 *
 * Defaults are small (RTT 80 ms) so the suite stays fast; for the numbers in the report run
 *   GORA_BENCH_RTT_MS=160 GORA_BENCH_KEYS=30 GORA_BENCH_PAUSE=1 npm test -- src/server/__tests__/terminal-latency
 */
import net, { type AddressInfo } from "node:net"
import os from "node:os"
import { join } from "node:path"
import { readFileSync } from "node:fs"
import type Database from "better-sqlite3"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import WebSocket from "ws"
import { router } from "../../main/lib/trpc"
import { terminalRouter } from "../../main/lib/trpc/routers/terminal"
import { terminalManager } from "../../main/lib/terminal/manager"
import { createServerClient, WS_MUTATION_PATHS, type ServerClient } from "../../main/server-connection/client"
import { SERVER_PROTOCOL_VERSION, type ServerHealth } from "../../shared/server-protocol"
import { PredictiveEcho } from "../../renderer/features/terminal/predictive-echo"
import { FakeScreen } from "../../renderer/features/terminal/test-support/fake-screen"
import * as pty from "node-pty"
import { DeviceRegistry } from "../auth"
import { createServerHttp, type ServerHttp } from "../http"

// GORA_BENCH_FLOOD runs the "before" case of backpressure by lifting its limit
vi.mock("../../main/lib/terminal/backpressure", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../main/lib/terminal/backpressure")>()
  return {
    ...real,
    createBackpressure: (options: Parameters<typeof real.createBackpressure>[0]) =>
      real.createBackpressure((globalThis as { __noBackpressure?: boolean }).__noBackpressure ? { ...options, pauseAbove: Number.POSITIVE_INFINITY } : options),
  }
})

const RTT_MS = Number(process.env.GORA_BENCH_RTT_MS ?? 80)
const KEYS = Number(process.env.GORA_BENCH_KEYS ?? 12)
const INTERVAL_MS = Math.round(RTT_MS / 2)
const WITH_PAUSE = process.env.GORA_BENCH_PAUSE === "1"

const sql = (file: string) => readFileSync(join(process.cwd(), "drizzle", file), "utf8")
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** TCP proxy that adds `oneWayMs` each way, a round trip on every new connection, and a bounded in-flight queue. */
function delayProxy(targetPort: number, oneWayMs: number, downBytesPerSec = 0): Promise<{ port: number; close: () => void; sockets: Set<net.Socket> }> {
  const sockets = new Set<net.Socket>()
  const server = net.createServer((client) => {
    const upstream = net.connect(targetPort, "127.0.0.1")
    sockets.add(client)
    sockets.add(upstream)
    const pipe = (from: net.Socket, to: net.Socket, firstExtraMs: number, bytesPerSec = 0) => {
      let queued = 0
      let first = true
      let freeAt = 0
      from.on("data", (chunk) => {
        let delay = oneWayMs + (first ? firstExtraMs : 0)
        first = false
        if (bytesPerSec > 0) {
          // a slow link serialises the bytes: this chunk leaves when the previous ones have
          const leave = Math.max(performance.now() + delay, freeAt) + (chunk.length / bytesPerSec) * 1000
          freeAt = leave
          delay = leave - performance.now()
        }
        queued += chunk.length
        if (queued > 64 * 1024) from.pause()
        setTimeout(() => {
          if (!to.destroyed) to.write(chunk)
          queued -= chunk.length
          if (queued < 32 * 1024) from.resume()
        }, delay)
      })
      from.on("close", () => setTimeout(() => to.destroy(), oneWayMs))
      from.on("error", () => to.destroy())
    }
    pipe(client, upstream, oneWayMs * 2)
    pipe(upstream, client, 0, downBytesPerSec)
  })
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve({
        port: (server.address() as AddressInfo).port,
        sockets,
        close: () => {
          for (const socket of sockets) socket.destroy()
          server.close()
        },
      }),
    ),
  )
}

let db: Database.Database
let http: ServerHttp
let proxy: Awaited<ReturnType<typeof delayProxy>>
let token: string

beforeAll(async () => {
  const Sqlite = (await import("better-sqlite3")).default
  db = new Sqlite(":memory:")
  db.exec(sql("0038_api_devices.sql"))
  db.exec(sql("0057_device_roles.sql"))
  db.exec("ALTER TABLE api_devices ADD member_id text")
  const registry = new DeviceRegistry({ sqlite: db })
  token = registry.create({ label: "Mac", platform: "darwin" }).token
  const health = (): ServerHealth => ({ serverId: "s", profileId: "p", protocolVersion: SERVER_PROTOCOL_VERSION, leaseEpoch: 1 })
  http = createServerHttp({
    router: router({ terminal: terminalRouter }),
    registry,
    health,
    bootstrap: async (_req, res) => { res.statusCode = 404; res.end() },
    executor: async (_req, res) => { res.statusCode = 200; res.end() },
    log: () => {},
  })
  await new Promise<void>((resolve) => http.server.listen(0, "127.0.0.1", resolve))
  proxy = await delayProxy((http.server.address() as AddressInfo).port, RTT_MS / 2)
})

afterAll(async () => {
  proxy.close()
  await terminalManager.cleanup()
  await http.close()
  db.close()
})

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!
}

interface Result { p50: number; p90: number; max: number; samples: number[]; afterPause?: number; drawMs?: number[]; screenText?: string; screenMarked?: string; rollbacks?: number }

async function measure(label: string, viaWebSocket: boolean, keepAliveMs: number, predict = false): Promise<Result> {
  const paths = ["terminal.write", "terminal.resize"]
  if (!viaWebSocket) for (const path of paths) (WS_MUTATION_PATHS as Set<string>).delete(path)
  http.server.keepAliveTimeout = keepAliveMs
  const client: ServerClient = createServerClient({
    baseUrl: `http://127.0.0.1:${proxy.port}`,
    getToken: () => token,
    WebSocket: WebSocket as unknown as typeof WebSocket,
    log: () => {},
  })
  const paneId = `latency-${label}`
  // The renderer's predictor in front of a one-row screen (what xterm shows), fed with the real echo
  const screen = new FakeScreen()
  screen.cols = 120
  const predictor = new PredictiveEcho(screen, { mode: () => (predict ? "on" : "off") })
  const drawMs: number[] = []
  let outputWrites = 0
  let echoed = 0
  const waiters: Array<{ count: number; at: number; resolve: (ms: number) => void }> = []
  try {
    const started = new Promise<void>((resolve) => {
      client.subscription("terminal.stream", paneId, {
        onStarted: resolve,
        onData: (event) => {
          const e = event as { type: string; data?: string }
          if (process.env.GORA_BENCH_DEBUG) console.log("[ev]", JSON.stringify(e).slice(0, 120))
          if (e.type !== "data") return
          outputWrites += 1
          predictor.onOutput(e.data ?? "")
          echoed += (e.data ?? "").replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").length
          for (const waiter of [...waiters]) {
            if (echoed >= waiter.count) {
              waiters.splice(waiters.indexOf(waiter), 1)
              waiter.resolve(performance.now() - waiter.at)
            }
          }
        },
        onError: (error) => { if (process.env.GORA_BENCH_DEBUG) console.log("[err]", String(error)) },
      })
    })
    await started
    await client.mutation("terminal.createOrAttach", { paneId, cwd: os.tmpdir(), cols: 80, rows: 24 })
    // `cat` echoes each key through the line discipline: nothing but the transport and the PTY in the way
    await client.mutation("terminal.write", { paneId, data: "stty -echoctl; cat\n" })
    await sleep(RTT_MS * 4)
    screen.write("\r\n") // cat's cursor sits at the start of an empty line, like a prompt without a prefix
    screen.write("$ ")
    const key = (i: number) => String.fromCharCode(97 + (i % 26))
    const typeKey = (i: number): Promise<number> => {
      const target = echoed + 1
      const at = performance.now()
      const done = new Promise<number>((resolve) => waiters.push({ count: target, at, resolve }))
      client.mutation("terminal.write", { paneId, data: key(i) }).catch(() => {})
      return done
    }
    for (let i = 0; i < 3; i += 1) {
      await typeKey(i)
    }
    await sleep(RTT_MS * 2)

    // keys faster than one round trip, as when typing a word
    const pending: Promise<number>[] = []
    const echoBase = echoed
    for (let i = 0; i < KEYS; i += 1) {
      const target = echoBase + i + 1
      const at = performance.now()
      pending.push(new Promise<number>((resolve) => waiters.push({ count: target, at, resolve })))
      const before = screen.log.length
      const drawStart = performance.now()
      predictor.onInput(key(i))
      if (predict && screen.log.length > before) drawMs.push(performance.now() - drawStart)
      client.mutation("terminal.write", { paneId, data: key(i) }).catch(() => {})
      await sleep(INTERVAL_MS)
    }
    const samples = await Promise.all(pending)
    const result: Result = { p50: percentile(samples, 50), p90: percentile(samples, 90), max: Math.max(...samples), samples, drawMs, screenText: screen.text(), screenMarked: screen.marked(), rollbacks: predictor.pendingCount }

    if (WITH_PAUSE) {
      await sleep(6000)
      result.afterPause = await typeKey(0)
    }
    return result
  } finally {
    for (const path of paths) (WS_MUTATION_PATHS as Set<string>).add(path)
    await client.close()
  }
}

describe("keystroke-to-echo latency through a delayed link", () => {
  it(`keys over the WebSocket beat one HTTP POST per key (RTT ${RTT_MS} ms, a key every ${INTERVAL_MS} ms)`, async () => {
    const before = await measure("before", false, 5_000)
    const after = await measure("after", true, 65_000)
    const predicted = await measure("predicted", true, 65_000, true)
    const fmt = (r: Result) => `p50 ${r.p50.toFixed(0)} ms, p90 ${r.p90.toFixed(0)} ms, max ${r.max.toFixed(0)} ms${r.afterPause !== undefined ? `, first key after a 6 s pause ${r.afterPause.toFixed(0)} ms` : ""}`
    const drawn = predicted.drawMs ?? []
    console.log(`[latency] predictor: ${drawn.length}/${KEYS} keys drawn before any echo, draw call p50 ${percentile(drawn, 50).toFixed(3)} ms max ${Math.max(...drawn).toFixed(3)} ms; confirmed by the real echo after p50 ${predicted.p50.toFixed(0)} ms; screen "${predicted.screenText}", ${predicted.rollbacks} predictions left pending`)
    console.log(`[latency] RTT ${RTT_MS} ms, ${KEYS} keys\n[latency] before (HTTP POST per key): ${fmt(before)}\n[latency] after (WebSocket):          ${fmt(after)}`)
    expect(after.p50).toBeLessThan(before.p50)
    // the first key of a line is held back until one echo has been seen (a no-echo prompt must never show it); the
    // keys typed within that first round trip are drawn when the echo arrives, the rest at once.
    // The real echo confirmed all of them: nothing left pending, the text is what was typed
    expect(drawn.length).toBeGreaterThanOrEqual(KEYS - 5)
    expect(drawn.length).toBeLessThan(KEYS)
    expect(Math.max(...drawn)).toBeLessThan(5)
    expect(predicted.rollbacks).toBe(0)
    expect(predicted.screenMarked).not.toContain("«") // nothing left dimmed: every prediction was confirmed
    expect(predicted.screenText).toBe(`$ abc${Array.from({ length: KEYS }, (_, i) => String.fromCharCode(97 + (i % 26))).join("")}`)
    // the floor is one round trip plus the PTY; the old path pays channel opens on top
    expect(after.p50).toBeLessThan(RTT_MS * 1.6)
  }, 60_000)
})

describe.runIf(process.env.GORA_BENCH_FLOOD === "1")("terminal output flood through a 0.4 MB/s link", () => {
  it("batches PTY reads into far fewer frames", async () => {
    const reads = await new Promise<number>((resolve) => {
      let count = 0
      const p = pty.spawn("sh", ["-c", "seq 1 200000"], { name: "xterm-256color", cols: 80, rows: 24 })
      p.onData(() => { count += 1 })
      p.onExit(() => resolve(count))
    })
    const events = await new Promise<number>((resolve) => {
      let count = 0
      const paneId = "flood-batch"
      terminalManager.on(`data:${paneId}`, () => { count += 1 })
      terminalManager.on(`exit:${paneId}`, () => resolve(count))
      void terminalManager.createOrAttach({ paneId, cwd: os.tmpdir(), cols: 80, rows: 24 }).then(() => terminalManager.write({ paneId, data: "seq 1 200000; exit\n" }))
    })
    console.log(`[flood] seq 1 200000: ${reads} PTY reads (one frame each before), ${events} frames after batching`)
    expect(events).toBeLessThan(reads / 5)
  }, 60_000)

  for (const withBrake of [false, true]) {
    it(`Ctrl+C ${withBrake ? "with" : "without"} backpressure: time until the shell answers after \`yes\` flooded for 3 s`, async () => {
      ;(globalThis as { __noBackpressure?: boolean }).__noBackpressure = !withBrake
      const slow = await delayProxy((http.server.address() as AddressInfo).port, RTT_MS / 2, 400_000)
      const client = createServerClient({ baseUrl: `http://127.0.0.1:${slow.port}`, getToken: () => token, WebSocket: WebSocket as unknown as typeof WebSocket, log: () => {} })
      const paneId = `flood-${withBrake}`
      let text = ""
      try {
        await new Promise<void>((resolve) => {
          // Like the renderer: subscribe with acks and report what has arrived every 50,000 characters
          let ackedEnd = 0
          client.subscription("terminal.stream", { paneId, acks: true }, {
            onStarted: resolve,
            onData: (e) => {
              const ev = e as { type: string; data?: string; end?: number }
              if (ev.type !== "data") return
              text += ev.data
              if (ev.end !== undefined && ev.end - ackedEnd >= 50_000) {
                ackedEnd = ev.end
                void client.query("terminal.ack", { paneId, end: ev.end }).catch(() => {})
              }
            },
            onError: () => {},
          })
        })
        await client.mutation("terminal.createOrAttach", { paneId, cwd: os.tmpdir(), cols: 80, rows: 24 })
        await client.mutation("terminal.write", { paneId, data: "yes flood-line\n" })
        await sleep(3000)
        const t0 = performance.now()
        text = ""
        void client.mutation("terminal.write", { paneId, data: "\x03" }).catch(() => {})
        void client.mutation("terminal.write", { paneId, data: "\recho interrupted-ok\n" }).catch(() => {})
        const limit = 20_000
        // the typed command echoes as "$ echo interrupted-ok"; the command's own output starts a line (after the shell's `ESC[?2004l CR`)
        while (!/[\r\n]interrupted-ok\r\n/.test(text.replace(/flood-line\r\n/g, "")) && performance.now() - t0 < limit) await sleep(20)
        const took = performance.now() - t0
        console.log(`[flood] Ctrl+C ${withBrake ? "with" : "without"} backpressure: shell answered after ${took >= limit ? `more than ${limit / 1000} s (gave up)` : `${(took / 1000).toFixed(1)} s`}`)
      } finally {
        void client.mutation("terminal.write", { paneId, data: "\x03" }).catch(() => {})
        await client.close()
        slow.close()
        ;(globalThis as { __noBackpressure?: boolean }).__noBackpressure = false
      }
    }, 90_000)
  }
})
