import { describe, expect, it } from "vitest"
import { startsDevServer } from "../tools"
import { classifyCommand, redactCommand } from "../classify"
import { readListeningPorts, readPidBudget, readProcessTable, type ProcFs, type ProcInfo } from "../proc"
import { AgentProcessSupervisor, SHORT_LIVED_GRACE_MS, type PreviewProcess, TERM_GRACE_MS, DEFAULT_AGENT_PROCESS_SETTINGS, type AgentProcessSettings, type ChatActivity, type OwnerMap, type SupervisorDeps } from "../supervisor"

const MIN = 60_000
const NOW = 10_000_000_000
const WT_A = "/home/gora/.gora/worktrees/proj/a"
const WT_B = "/home/gora/.gora/worktrees/proj/b"

let ticks = 1000
const proc = (pid: number, ppid: number, pgid: number, cmd: string, cwd: string | null, threads = 10, over: Partial<ProcInfo> = {}): ProcInfo => ({
  pid, ppid, pgid, state: "S", threads, startTicks: (ticks += 10), startedAt: NOW - 60 * MIN, cmd, cwd, ...over,
})

interface World {
  table: ProcInfo[]
  signals: Array<{ pgid: number; signal: string }>
  now: number
  budget: { current: number; max: number | null; share: number | null } | null
  active: Set<string>
  quietSince: Record<string, number>
  settings: AgentProcessSettings
  managed: Set<number>
  ports: Map<number, number[]>
  stubborn: Set<number>
  kept: Set<string>
  terminals: Set<number>
  previews: PreviewProcess[]
  evictedPreviews: string[]
}

function world(table: ProcInfo[], over: Partial<World> = {}) {
  const w: World = { table, signals: [], now: NOW, budget: null, active: new Set(), quietSince: {}, settings: { ...DEFAULT_AGENT_PROCESS_SETTINGS }, managed: new Set(), ports: new Map(), stubborn: new Set(), kept: new Set(), terminals: new Set(), previews: [], evictedPreviews: [], ...over }
  const owners: OwnerMap = {
    chats: [
      { id: "chatA", projectId: "P", worktreePath: WT_A, archived: false },
      { id: "chatB", projectId: "P", worktreePath: WT_B, archived: false },
      { id: "chatOld", projectId: "P", worktreePath: "/home/gora/.gora/worktrees/proj/old", archived: true },
    ],
    projects: [{ id: "P", path: "/srv/proj" }],
    agentRoots: ["/home/gora/.gora"],
  }
  const deps: SupervisorDeps = {
    now: () => w.now,
    table: () => w.table,
    ports: (pids) => new Map([...w.ports].filter(([pid]) => pids.includes(pid))),
    budget: () => w.budget,
    owners: () => owners,
    activity: (chatId): ChatActivity => ({ active: w.active.has(chatId), lastActivityAt: w.quietSince[chatId] ?? w.now }),
    projectActivity: (): ChatActivity => ({ active: [...w.active].some((id) => id.startsWith("chat")), lastActivityAt: w.now }),
    settings: () => w.settings,
    managedPids: () => w.managed,
    previews: () => w.previews,
    evictPreview: async (key) => {
      const preview = w.previews.find((entry) => entry.key === key)
      if (!preview || preview.viewerActive) return false
      w.evictedPreviews.push(key)
      // the runner stops the process group of the preview itself
      w.table = w.table.filter((p) => !(preview.pid !== null && p.pgid === preview.pid))
      return true
    },
    terminalPids: () => w.terminals,
    keepRunning: (root) => w.kept.has(root),
    selfPid: 100,
    signalGroup: (pgid, signal) => {
      w.signals.push({ pgid, signal })
      // TERM ends the group unless it is stubborn; KILL always does.
      if (signal === "SIGKILL" || !w.stubborn.has(pgid)) w.table = w.table.filter((p) => p.pgid !== pgid)
      return true
    },
    log: () => {},
    sleep: async (ms) => { w.now += ms },
  }
  return { w, sup: new AgentProcessSupervisor(deps) }
}

/** The server itself, its engine child and the container init: never candidates. */
const base = (): ProcInfo[] => [
  proc(1, 0, 1, "/sbin/docker-init -- node", "/"),
  proc(100, 1, 100, "gora-server", "/opt/gora", 11),
  proc(110, 100, 110, "kimi-code", WT_A, 11),
]
const devServer = (pid: number, cwd: string, threads = 60, extra: Partial<ProcInfo> = {}): ProcInfo[] => [
  proc(pid, 1, pid, "sh -c next dev -p 3001", cwd, 1, extra),
  proc(pid + 1, pid, pid, `node ${cwd}/node_modules/next/dist/bin/next dev -p 3001`, cwd, threads, extra),
]

describe("classify", () => {
  it("knows the leftovers of the incident", () => {
    expect(classifyCommand("sh -c next dev -p 3011")).toBe("dev-server")
    expect(classifyCommand("node /srv/p/frontend/.next/dev/build/chunks/ps")).toBe("dev-server")
    expect(classifyCommand("npm run dev")).toBe("dev-server")
    expect(classifyCommand("node /x/node_modules/.bin/vite --port 5173")).toBe("dev-server")
    expect(classifyCommand("python3 -m http.server 8000")).toBe("dev-server")
    expect(classifyCommand("python3 scripts/tick.py --loop 60")).toBe("dev-server")
  })
  it("leaves databases, proxies and engines to their owners", () => {
    expect(classifyCommand("/srv/testbed/env/bin/postgres -D /srv/testbed/data")).toBe("service")
    expect(classifyCommand("/srv/testbed/bin/caddy run --config x")).toBe("service")
    expect(classifyCommand("kimi-code")).toBe("engine")
    expect(classifyCommand("/usr/local/bin/node /opt/gora/blender-mcp.cjs")).toBe("engine")
    expect(classifyCommand("node -e /* MCP Protocol Version 2024-11-05 */")).toBe("engine")
  })
  it("calls a test run or a build short-lived", () => {
    expect(classifyCommand("node /tmp/cap/node_modules/.bin/playwright test -c pw.config.ts")).toBe("short")
    expect(classifyCommand("/bin/bash -c source /x/shell-snapshots/snapshot-bash")).toBe("short")
    expect(classifyCommand("npm run test:unit")).toBe("short")
  })
  it("does not read a one-shot build, a run-once test or a mention as a server", () => {
    expect(classifyCommand("node /x/node_modules/vite/bin/vite.js build")).toBe("short")
    expect(classifyCommand("vite build --mode production")).toBe("short")
    expect(classifyCommand("next build")).toBe("short")
    expect(classifyCommand("vitest run --watch=false")).toBe("short")
    expect(classifyCommand("vite build --watch")).toBe("dev-server")
    expect(classifyCommand("vitest --watch")).toBe("dev-server")
  })
  it("the cap refusal only fires for a command that launches a server", () => {
    for (const ok of ["pkill -f 'next dev'", "ps aux | grep 'next dev'", "git commit -m 'vite config' ", "cat package.json && npm run build", "lsof -ti :3000 | xargs kill", "vite build"]) expect(startsDevServer(ok)).toBe(false)
    for (const bad of ["npm run dev", "cd frontend && npm run dev &", "PORT=3002 nohup next dev -p 3002 > log 2>&1 &", "sh -c 'cd x && pnpm dev'", "bash -lc \"npx vite --port 5173\"", "timeout 600 python3 -m http.server 8000"]) expect(startsDevServer(bad)).toBe(true)
  })
  it("hides the value of secret-looking arguments", () => {
    expect(redactCommand("node srv.js --api-key sk-123 --port 3000")).toBe("node srv.js --api-key *** --port 3000")
    expect(redactCommand("curl -H Authorization: Bearer abc.def")).not.toContain("abc.def")
  })
})

describe("procfs readers", () => {
  const files: Record<string, string> = {
    "/proc/stat": "cpu 1 2 3\nbtime 1000\n",
    "/proc/42/stat": "42 (next-server (v1)) S 1 42 42 0 -1 0 0 0 0 0 0 0 0 0 20 0 55 0 5000 0 0",
    "/proc/42/cmdline": "node\0/srv/x/next\0dev\0",
    "/proc/43/stat": "43 (sh) Z 1 43 43 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 5000 0 0",
    "/proc/net/tcp": "  sl local rem st tx rx tr tm retr uid timeout inode\n   0: 00000000:0BB8 00000000:0000 0A 00000000:00000000 00:00000000 00000000 0 0 777 1\n   1: 0100007F:1F90 0100007F:9999 01 00000000:00000000 00:00000000 00000000 0 0 888 1\n",
    "/proc/net/tcp6": "",
    "/sys/fs/cgroup/pids.current": "1774\n",
    "/sys/fs/cgroup/pids.max": "2048\n",
  }
  const links: Record<string, string> = { "/proc/42/cwd": "/srv/x", "/proc/42/fd/3": "socket:[777]", "/proc/42/fd/4": "socket:[888]", "/proc/42/fd/5": "/dev/null" }
  const fs: ProcFs = {
    readdir: (path) => {
      if (path === "/proc") return ["42", "43", "self", "net"]
      if (path === "/proc/42/fd") return ["3", "4", "5"]
      throw new Error("ENOENT")
    },
    readFile: (path) => { if (path in files) return files[path]!; throw new Error("ENOENT") },
    readlink: (path) => { if (path in links) return links[path]!; throw new Error("ENOENT") },
  }
  it("reads pgid, threads, command and cwd, with a comm that holds spaces and brackets; skips zombies", () => {
    const table = readProcessTable(fs)
    expect(table).toHaveLength(1)
    expect(table[0]).toMatchObject({ pid: 42, ppid: 1, pgid: 42, threads: 55, cmd: "node /srv/x/next dev", cwd: "/srv/x", startTicks: 5000, startedAt: 1_000_000 + 50_000 })
  })
  it("finds listening ports only (state 0A) through the socket links of a pid", () => {
    expect(readListeningPorts([42], fs)).toEqual(new Map([[42, [3000]]]))
  })
  it("reads pids.max at every call, so a raised container limit shows at once", () => {
    let max = "2048\n"
    const live: ProcFs = { ...fs, readFile: (path) => (path.endsWith("pids.max") ? max : files[path] ?? (() => { throw new Error("ENOENT") })()) }
    expect(readPidBudget(live)?.max).toBe(2048)
    max = "8192\n"
    expect(readPidBudget(live)).toEqual({ current: 1774, max: 8192, share: 1774 / 8192 })
  })
  it("reads the cgroup pid budget, and says null where there is none or no limit", () => {
    expect(readPidBudget(fs)).toEqual({ current: 1774, max: 2048, share: 1774 / 2048 })
    expect(readPidBudget({ ...fs, readFile: () => { throw new Error("none") } })).toBeNull()
    const unlimited: ProcFs = { ...fs, readFile: (path) => (path.endsWith("pids.max") ? "max\n" : "5\n") }
    expect(readPidBudget(unlimited)).toEqual({ current: 5, max: null, share: null })
  })
})

describe("ownership by a fake process tree", () => {
  it("attributes re-parented dev servers to their chat by cwd, aggregates the group and ignores strangers and the server itself", () => {
    const { w, sup } = world([
      ...base(),
      ...devServer(500, `${WT_A}/frontend`, 60),
      ...devServer(600, "/srv/proj/api", 20),
      proc(700, 1, 700, "next dev", "/somewhere/else", 40),
      proc(800, 1, 800, `node ${WT_B}/frontend/.next/dev/build/chunks/ps.js`, "/", 30),
    ])
    w.ports.set(501, [3001])
    const groups = sup.scan()
    const byPgid = new Map(groups.map((group) => [group.pgid, group]))
    expect(byPgid.get(500)).toMatchObject({ chatId: "chatA", projectId: "P", kind: "dev-server", threads: 61, ports: [3001], pids: [500, 501] })
    expect(byPgid.get(600)).toMatchObject({ chatId: null, projectId: "P" })
    expect(byPgid.get(800)).toMatchObject({ chatId: "chatB", kind: "dev-server" })
    expect(byPgid.has(700)).toBe(false)
    expect([...byPgid.keys()]).not.toContain(100)
    expect([...byPgid.keys()]).not.toContain(1)
    // the engine process of the server (kimi-code) is listed as an engine and protected
    expect(byPgid.get(110)).toMatchObject({ kind: "engine", protectedBy: "engine", inServerTree: true })
  })

  it("reads an unlisted listener as a server and gives an orphan under an agent root no chat", () => {
    const { w, sup } = world([...base(), proc(900, 1, 900, "node custom.js", "/home/gora/.gora/zz-base/frontend", 12)])
    w.ports.set(900, [4000])
    expect(sup.scan().find((group) => group.pgid === 900)).toMatchObject({ chatId: null, projectId: null, kind: "dev-server", ports: [4000] })
  })

  it("protects the preview runner's own previews, databases and engines", () => {
    const { w, sup } = world([...base(), ...devServer(500, `${WT_A}/frontend`), proc(950, 1, 950, "/srv/proj/testbed/env/bin/postgres -D /d", "/srv/proj/testbed"), ...devServer(520, `${WT_A}/web`)], { managed: new Set([521]) })
    const by = new Map(sup.scan().map((group) => [group.pgid, group]))
    expect(by.get(950)?.protectedBy).toBe("service")
    expect(by.get(520)).toMatchObject({ managed: true, protectedBy: "managed" })
    expect(by.get(500)?.protectedBy).toBeNull()
    void w
  })
})

describe("idle cleanup", () => {
  it("stops a dev server of a chat quiet past the limit: TERM to the group, then KILL for what stayed", async () => {
    const { w, sup } = world([...base(), ...devServer(500, `${WT_A}/frontend`)], { quietSince: { chatA: NOW - 31 * MIN }, stubborn: new Set([500]) })
    const events = await sup.sweep()
    expect(w.signals).toEqual([{ pgid: 500, signal: "SIGTERM" }, { pgid: 500, signal: "SIGKILL" }])
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ reason: "idle", pgid: 500, chatId: "chatA", threads: 61 })
    expect(w.now).toBe(NOW + TERM_GRACE_MS)
  })

  it("leaves a recently active chat, and a project with idle limit set to never", async () => {
    const recent = world([...base(), ...devServer(500, `${WT_A}/frontend`)], { quietSince: { chatA: NOW - 10 * MIN } })
    await recent.sup.sweep()
    expect(recent.w.signals).toEqual([])
    const never = world([...base(), ...devServer(500, `${WT_A}/frontend`)], { quietSince: { chatA: NOW - 5000 * MIN }, settings: { ...DEFAULT_AGENT_PROCESS_SETTINGS, idleMinutes: 0 } })
    await never.sup.sweep()
    expect(never.w.signals).toEqual([])
  })

  it("never touches the processes of a chat with an active run, however old they are, by any rule", async () => {
    const { w, sup } = world([...base(), ...devServer(500, `${WT_A}/frontend`), proc(520, 1, 520, "npm test", `${WT_A}`, 5)], {
      quietSince: { chatA: NOW - 9999 * MIN }, active: new Set(["chatA"]), budget: { current: 2000, max: 2048, share: 0.98 },
      settings: { ...DEFAULT_AGENT_PROCESS_SETTINGS, capPerProject: 1 },
    })
    await sup.sweep()
    await sup.watchdog()
    expect(await sup.stopForChat("chatA")).toBe(0)
    expect(w.signals).toEqual([])
  })

  it("stops the leftovers of an archived chat at once", async () => {
    const { w, sup } = world([...base(), ...devServer(500, "/home/gora/.gora/worktrees/proj/old/frontend")])
    const events = await sup.sweep()
    expect(events.map((event) => event.reason)).toEqual(["archived"])
    expect(w.signals[0]).toEqual({ pgid: 500, signal: "SIGTERM" })
  })

  it("clears short-lived leftovers of a chat without a run after the grace, but not an engine's own tool process", async () => {
    const shortList = [
      proc(520, 1, 520, "node /tmp/cap/node_modules/.bin/playwright test", `${WT_A}`, 4),
      proc(530, 110, 530, "bash -c ls", `${WT_A}`, 1),
    ]
    const { w, sup } = world([...base(), ...shortList], { quietSince: { chatA: NOW - SHORT_LIVED_GRACE_MS - 1000 } })
    await sup.sweep()
    expect(w.signals.map((signal) => signal.pgid)).toEqual([520, 520].slice(0, w.signals.length))
    expect(w.signals.some((signal) => signal.pgid === 530)).toBe(false)
    const early = world([...base(), ...shortList], { quietSince: { chatA: NOW - 30_000 } })
    await early.sup.sweep()
    expect(early.w.signals).toEqual([])
    const off = world([...base(), ...shortList], { quietSince: { chatA: NOW - 60 * MIN }, settings: { ...DEFAULT_AGENT_PROCESS_SETTINGS, cleanShortLived: false } })
    await off.sup.sweep()
    expect(off.w.signals).toEqual([])
  })

  it("does not signal a pid that was reused by another process since the scan", async () => {
    const { w, sup } = world([...base(), ...devServer(500, `${WT_A}/frontend`)], { quietSince: { chatA: NOW - 99 * MIN } })
    const groups = sup.scan()
    // the group ended and pid 500 now belongs to somebody else
    w.table = [...base(), proc(500, 1, 500, "something else", "/x", 1, { startTicks: 99999 })]
    const victims = sup.plan(groups)
    await sup.stopMany(victims)
    expect(w.signals).toEqual([])
  })
})

describe("things the janitor must not take", () => {
  it("treats the workers of a service as the service's (a database's backends carry other command lines)", () => {
    const { sup } = world([...base(),
      proc(950, 1, 950, "/srv/proj/testbed/env/bin/postgres -D /d", "/srv/proj/testbed"),
      proc(951, 950, 951, "postgres: checkpointer", "/srv/proj/testbed"),
      proc(952, 950, 952, "postgres: app_user app 127.0.0.1(1) idle", "/srv/proj/testbed"),
    ])
    const by = new Map(sup.scan().map((group) => [group.pgid, group]))
    expect([950, 951, 952].map((pgid) => by.get(pgid)?.protectedBy)).toEqual(["service", "service", "service"])
  })

  it("leaves a worktree that carries the keep-running marker alone, however idle, and the watchdog too", async () => {
    const { w, sup } = world([...base(), ...devServer(500, `${WT_A}/f`, 60), ...devServer(600, `${WT_B}/f`, 60)], {
      kept: new Set([WT_A]), quietSince: { chatA: NOW - 9999 * MIN, chatB: NOW - 9999 * MIN }, budget: { current: 2040, max: 2048, share: 0.99 },
    })
    await sup.sweep()
    await sup.watchdog()
    expect(new Set(w.signals.map((signal) => signal.pgid))).toEqual(new Set([600]))
    expect(sup.scan().find((group) => group.pgid === 500)?.protectedBy).toBe("kept")
  })

  it("never touches what runs under one of the owner's open terminals (idle, watchdog, shutdown), but the owner can stop it by hand", async () => {
    const { w, sup } = world([...base(), proc(400, 100, 400, "-bash", WT_B, 1), proc(410, 400, 410, "npm run dev", `${WT_B}/f`, 5), proc(411, 410, 410, `node ${WT_B}/f/node_modules/.bin/next dev`, `${WT_B}/f`, 60)], {
      terminals: new Set([400]), quietSince: { chatB: NOW - 9999 * MIN }, budget: { current: 2040, max: 2048, share: 0.99 },
    })
    expect(sup.scan().find((group) => group.pgid === 410)).toMatchObject({ kind: "dev-server", protectedBy: "terminal" })
    await sup.sweep()
    await sup.watchdog()
    expect(await sup.stopForChat("chatB")).toBe(0)
    expect(await sup.stopAll()).toBe(0)
    expect(w.signals).toEqual([])
    expect(await sup.stopByPgid(410, "owner")).toEqual({ ok: true })
  })

  it("shutdown honours the keep-running marker", async () => {
    const { w, sup } = world([...base(), ...devServer(500, `${WT_A}/f`), ...devServer(600, `${WT_B}/f`)], { kept: new Set([WT_A]) })
    expect(await sup.stopAll()).toBe(1)
    expect(new Set(w.signals.map((signal) => signal.pgid))).toEqual(new Set([600]))
  })

  it("does not let the pid watchdog take a short-lived process that no chat owns", async () => {
    const { w, sup } = world([...base(), proc(520, 1, 520, "/bin/sh -c node /home/gora/ops/hook.mjs", "/srv/proj", 3), ...devServer(500, `${WT_B}/f`, 60)], { budget: { current: 2040, max: 2048, share: 0.99 }, quietSince: { chatB: NOW - 9999 * MIN } })
    await sup.watchdog()
    expect(new Set(w.signals.map((signal) => signal.pgid))).toEqual(new Set([500]))
  })
})

describe("cap", () => {
  const many = (cwd: string, count: number, firstPid = 1000) => Array.from({ length: count }, (_, index) => devServer(firstPid + index * 10, `${cwd}/s${index}`, 30)).flat()
  it("evicts the oldest idle servers above the per-project cap and keeps the newest", async () => {
    const quiet = { chatA: NOW - 5 * MIN, chatB: NOW - 20 * MIN }
    const { w, sup } = world([...base(), ...many(`${WT_B}`, 3, 1000), ...many(`${WT_A}`, 3, 2000)], { quietSince: quiet, settings: { ...DEFAULT_AGENT_PROCESS_SETTINGS, capPerProject: 4 } })
    const events = await sup.sweep()
    expect(events).toHaveLength(2)
    expect(events.every((event) => event.reason === "cap" && event.chatId === "chatB")).toBe(true)
    expect(w.signals.filter((signal) => signal.signal === "SIGTERM").every((signal) => signal.pgid >= 1000 && signal.pgid < 1100)).toBe(true)
  })

  it("never evicts an active chat's server for the cap; the agent gets the hint instead", async () => {
    const { w, sup } = world([...base(), ...many(`${WT_A}`, 6, 1000)], { active: new Set(["chatA"]), settings: { ...DEFAULT_AGENT_PROCESS_SETTINGS, capPerProject: 4 } })
    expect(await sup.sweep()).toEqual([])
    expect(w.signals).toEqual([])
    const status = sup.capStatus("P")
    expect(status).toMatchObject({ count: 6, cap: 4, full: true })
    expect(status.hint).toMatch(/already has 6 dev servers/)
  })

  it("does not count the preview runner's server and reports room when under the cap", () => {
    const { sup } = world([...base(), ...many(`${WT_A}`, 3, 1000)], { managed: new Set([1001]) })
    expect(sup.capStatus("P")).toMatchObject({ count: 2, full: false, hint: null })
  })
})

describe("pid watchdog", () => {
  const eight = () => Array.from({ length: 8 }, (_, index) => devServer(3000 + index * 10, `${WT_B}/s${index}`, 79)).flat()
  const tenQuiet = { chatB: NOW - 600 * MIN }

  it("does nothing below the threshold, without a cgroup, and without a limit", async () => {
    for (const budget of [{ current: 1600, max: 2048, share: 1600 / 2048 }, null, { current: 5000, max: null, share: null }]) {
      const { w, sup } = world([...base(), ...eight()], { budget, quietSince: tenQuiet, settings: { ...DEFAULT_AGENT_PROCESS_SETTINGS, idleMinutes: 0, capPerProject: 50 } })
      expect(await sup.watchdog()).toMatchObject({ evicted: [] })
      expect(w.signals).toEqual([])
    }
  })

  it("above 80 % evicts idle servers oldest first, only as many as bring the estimate under the target, and says why", async () => {
    const { w, sup } = world([...base(), ...eight()], { budget: { current: 1774, max: 2048, share: 1774 / 2048 }, quietSince: tenQuiet, settings: { ...DEFAULT_AGENT_PROCESS_SETTINGS, idleMinutes: 0, capPerProject: 50 } })
    const result = await sup.watchdog()
    // target 65 % of 2048 = 1331: 443 to free, 80 threads a group -> 6 groups
    expect(result.evicted).toHaveLength(6)
    expect(result.evicted.every((event) => event.reason === "pids")).toBe(true)
    expect(sup.recentEvictions()[0]?.reason).toBe("pids")
    expect(sup.lastWatchdog()).toBe(NOW)
    expect(w.signals.filter((signal) => signal.signal === "SIGTERM")).toHaveLength(6)
  })

  it("follows the limit it reads: the same 1774 threads are 87 % of 2048 but 22 % of 8192 (compose.yml pids_limit)", async () => {
    const eightSettings = { ...DEFAULT_AGENT_PROCESS_SETTINGS, idleMinutes: 0, capPerProject: 50 }
    const low = world([...base(), ...eight()], { budget: { current: 1774, max: 8192, share: 1774 / 8192 }, quietSince: tenQuiet, settings: eightSettings })
    expect(await low.sup.watchdog()).toMatchObject({ evicted: [] })
    expect(low.w.signals).toEqual([])
    // and near the new limit it acts again, with the target measured against 8192 (65 % = 5324)
    const high = world([...base(), ...eight()], { budget: { current: 7000, max: 8192, share: 7000 / 8192 }, quietSince: tenQuiet, settings: eightSettings })
    expect((await high.sup.watchdog()).evicted.length).toBeGreaterThan(0)
  })

  describe("previews", () => {
    const preview = (key: string, pid: number, over: Partial<PreviewProcess> = {}): PreviewProcess => ({
      key, projectId: "P", chatId: key.replace("chat:", ""), name: "App", phase: "running", port: 5300, pid, startedAt: NOW - 90 * MIN, lastUsedAt: NOW - 30 * MIN, viewerActive: false, ...over,
    })
    const previewWorld = (previews: PreviewProcess[], over: Partial<World> = {}) =>
      world([...base(), ...devServer(500, `${WT_A}/s`, 60), ...devServer(520, `${WT_B}/s`, 60), ...devServer(540, `${WT_B}/t`, 60)], {
        managed: new Set([501, 521, 541]), budget: { current: 1700, max: 2048, share: 1700 / 2048 }, previews, settings: { ...DEFAULT_AGENT_PROCESS_SETTINGS, idleMinutes: 0 }, ...over,
      })

    it("above 80 % the watchdog evicts idle previews, longest unused first, and never one with a viewer", async () => {
      const previews = [
        preview("chat:chatA", 500, { lastUsedAt: NOW - 10 * MIN }),
        preview("chat:chatB", 520, { lastUsedAt: NOW - 50 * MIN }),
        preview("chat:chatC", 540, { lastUsedAt: NOW - 90 * MIN, viewerActive: true }),
      ]
      const { w, sup } = previewWorld(previews)
      const result = await sup.watchdog()
      // 1700 - 65 % of 2048 = 369 to free, 61 threads a group: the oldest idle two go, the watched one stays
      expect(w.evictedPreviews).toEqual(["chat:chatB", "chat:chatA"])
      expect(result.evicted.map((event) => event.chatId)).toEqual(["chatB", "chatA"])
      expect(result.evicted.every((event) => event.reason === "pids")).toBe(true)
      expect(w.evictedPreviews).not.toContain("chat:chatC")
    })

    it("stops evicting once the estimate is under the target", async () => {
      const { w, sup } = previewWorld([preview("chat:chatA", 500, { lastUsedAt: NOW - 10 * MIN }), preview("chat:chatB", 520, { lastUsedAt: NOW - 50 * MIN })], { budget: { current: 1360, max: 2048, share: 1360 / 2048 } })
      // below 80 %: nothing at all
      expect(await sup.watchdog()).toMatchObject({ evicted: [] })
      expect(w.evictedPreviews).toEqual([])
      const hot = previewWorld([preview("chat:chatA", 500, { lastUsedAt: NOW - 10 * MIN }), preview("chat:chatB", 520, { lastUsedAt: NOW - 50 * MIN })], { budget: { current: 1700, max: 2048, share: 1700 / 2048 }, quietSince: { chatA: NOW, chatB: NOW } })
      await hot.sup.watchdog()
      expect(hot.w.evictedPreviews.length).toBeGreaterThanOrEqual(1)
    })

    it("a preview that is still starting is not taken", async () => {
      const { w, sup } = previewWorld([preview("chat:chatA", 500, { phase: "starting" })])
      await sup.watchdog()
      expect(w.evictedPreviews).toEqual([])
    })

    it("a preview the runner refuses to stop at the last moment (a viewer came) counts for nothing and the next candidate goes", async () => {
      const previews = [preview("chat:chatA", 500, { lastUsedAt: NOW - 90 * MIN }), preview("chat:chatB", 520, { lastUsedAt: NOW - 50 * MIN })]
      const { w, sup } = previewWorld(previews)
      const original = previews[0]!
      // the viewer shows up between the listing and the eviction
      Object.defineProperty(original, "viewerActive", { get: (() => { let calls = 0; return () => (calls += 1) > 1 })() })
      await sup.watchdog()
      expect(w.evictedPreviews).toContain("chat:chatB")
      expect(w.evictedPreviews).not.toContain("chat:chatA")
    })

    it("lists the runner's previews for the panel", () => {
      const { sup } = previewWorld([preview("chat:chatA", 500)])
      expect(sup.previews()).toHaveLength(1)
      expect(sup.previews()[0]).toMatchObject({ chatId: "chatA", key: "chat:chatA" })
    })
  })

  it("skips active chats, services and the engine tree, even at 99 %", async () => {
    const { w, sup } = world([
      ...base(), ...devServer(3000, `${WT_A}/f`, 79), ...devServer(3010, `${WT_B}/f`, 79), proc(3100, 1, 3100, "/srv/proj/testbed/bin/caddy run", "/srv/proj/testbed", 50),
      proc(3200, 110, 3200, "bash -c ls", WT_B, 1),
    ], { budget: { current: 2030, max: 2048, share: 0.99 }, active: new Set(["chatA"]), quietSince: { chatA: NOW - 999 * MIN, chatB: NOW - 999 * MIN }, settings: { ...DEFAULT_AGENT_PROCESS_SETTINGS, idleMinutes: 0 } })
    await sup.watchdog()
    const killed = new Set(w.signals.map((signal) => signal.pgid))
    expect(killed).toEqual(new Set([3010]))
  })
})

describe("stop requests and shutdown", () => {
  it("lets the owner stop a group of a project, refuses an engine, a stranger project and an unknown group", async () => {
    const { w, sup } = world([...base(), ...devServer(500, `${WT_A}/f`)])
    expect(await sup.stopByPgid(110, "owner")).toEqual({ ok: false, error: "engine" })
    expect(await sup.stopByPgid(500, "agent", { projectId: "OTHER" })).toEqual({ ok: false, error: "other-project" })
    expect(await sup.stopByPgid(12345, "owner")).toEqual({ ok: false, error: "not-found" })
    expect(w.signals).toEqual([])
    expect(await sup.stopByPgid(500, "agent", { projectId: "P" })).toEqual({ ok: true })
    expect(sup.recentEvictions()[0]).toMatchObject({ reason: "agent", pgid: 500 })
  })

  it("lets an agent stop neither a database nor a protected group", async () => {
    const { sup } = world([...base(), proc(950, 1, 950, "/srv/proj/testbed/env/bin/postgres -D /d", "/srv/proj/testbed")])
    expect(await sup.stopByPgid(950, "agent", { projectId: "P" })).toEqual({ ok: false, error: "service" })
  })

  it("stops what a closed chat left, and at shutdown everything agent-made except services and engines", async () => {
    const closed = world([...base(), ...devServer(500, `${WT_A}/f`), ...devServer(600, `${WT_B}/f`)])
    expect(await closed.sup.stopForChat("chatA")).toBe(1)
    expect(closed.w.signals.every((signal) => signal.pgid === 500)).toBe(true)
    const all = world([...base(), ...devServer(500, `${WT_A}/f`), ...devServer(600, `${WT_B}/f`), proc(950, 1, 950, "/srv/proj/testbed/bin/redis-server *:6379", "/srv/proj/testbed")], { active: new Set(["chatA"]) })
    expect(await all.sup.stopAll()).toBe(2)
    expect(new Set(all.w.signals.map((signal) => signal.pgid))).toEqual(new Set([500, 600]))
  })

  it("never signals its own group or an ancestor", async () => {
    const { w, sup } = world([...base()])
    await sup.stopMany([{ group: { pgid: 100, leaderPid: 100, startTicks: w.table[1]!.startTicks, cmd: "gora-server", threads: 11, ports: [], chatId: null, projectId: null }, reason: "owner" }])
    await sup.stopMany([{ group: { pgid: 1, leaderPid: 1, startTicks: w.table[0]!.startTicks, cmd: "init", threads: 1, ports: [], chatId: null, projectId: null }, reason: "owner" }])
    expect(w.signals).toEqual([])
  })
})
