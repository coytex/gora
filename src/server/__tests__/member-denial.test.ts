/**
 * Team members never reach the owner's personal sections, `mac`, `vault`, `settings`, the team page, or a project
 * that is not shared with them (design §9, «Проверка прав»). This is the per-procedure denial test:
 *
 *  1. every published procedure is classified (an unmapped one fails here and in device-role-map.test.ts), and the
 *     set a member can reach is pinned in fixtures/member-surface.json: a procedure that becomes reachable for a
 *     member fails until someone looks at it and adds it (UPDATE_MEMBER_SURFACE=1 rewrites the file);
 *  2. every reachable procedure refuses, before its body runs, an input that names a hidden project, chat,
 *     sub-chat, task, run or folder (NOT_FOUND, never a hint that it exists);
 *  3. every reachable query is run as the owner and as the member over a database that holds hidden projects: where
 *     the owner's answer holds hidden data the member's must not (and a control proves the fixture does leak to
 *     the owner and that the member does see the shared project);
 *  4. the websocket event stream, the file scope (folder checks behind files, terminal, the file index and
 *     /files) and the closed areas are checked on the real router and the real database.
 *
 * Runs on Electron's Node (better-sqlite3): skipped on plain Node.
 */
import { TRPCError } from "@trpc/server"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { DEVICE_PROCEDURE_AREAS } from "../../shared/device-role-map"
import { DEVICE_AREAS, decideDeviceProcedure, permissionsOf, type DeviceArea, type DeviceRole } from "../../shared/device-roles"
import { effectiveDeviceRole, MEMBER_CLOSED_AREAS } from "../../shared/members"

const FIXTURE = join(process.cwd(), "src/server/__tests__/fixtures/member-surface.json")
const HIDDEN = ["ZZ-HIDDEN", "zz-hidden", "zz-private"] as const
const SHARED_MARK = "ZZ-SHARED"

/** Rolled into one place so the static tests do not need a database. */
const memberRoles: Record<string, DeviceRole> = {
  "member, no terminal": effectiveDeviceRole({ role: "member", terminalEnabled: false }, { preset: "owner" }),
  "member, terminal": effectiveDeviceRole({ role: "member", terminalEnabled: true }, { preset: "owner" }),
  observer: effectiveDeviceRole({ role: "observer", terminalEnabled: false }, { preset: "owner" }),
  // A device cannot widen the member: even a custom «everything» device leaves the closed areas closed.
  "member on an unrestricted custom device": effectiveDeviceRole(
    { role: "member", terminalEnabled: true },
    { preset: "custom", permissions: { areas: Object.fromEntries(DEVICE_AREAS.map((area) => [area, "full"])) as Record<DeviceArea, "full">, fileScope: "server" } },
  ),
}

const areasOf = (spec: { area: string | readonly string[] }): readonly string[] => (typeof spec.area === "string" ? [spec.area] : spec.area)

function reachableBy(role: DeviceRole, paths: readonly string[]): string[] {
  return paths.filter((path) => {
    const spec = DEVICE_PROCEDURE_AREAS[path]
    return spec !== undefined && decideDeviceProcedure(role, spec).allowed
  })
}

describe("member areas (no database)", () => {
  it("closes personal, team, hub, settings, devices, mac and vault whatever the device says", () => {
    for (const [name, role] of Object.entries(memberRoles)) {
      const areas = permissionsOf(role).areas
      for (const area of MEMBER_CLOSED_AREAS) expect(areas[area], `${name}: ${area}`).toBe("none")
      expect(permissionsOf(role).fileScope, name).toBe("projects")
      expect(permissionsOf(role).memberId, name).toBeUndefined() // no id given in this fixture
    }
    // An observer never writes.
    expect(permissionsOf(memberRoles.observer!).areas).toMatchObject({ chats: "read", projects: "read", files: "read", terminal: "none" })
  })

  it("lets no procedure of a closed area through, and no unclassified one", () => {
    const published = Object.keys(DEVICE_PROCEDURE_AREAS)
    for (const [name, role] of Object.entries(memberRoles)) {
      for (const path of reachableBy(role, published)) {
        const spec = DEVICE_PROCEDURE_AREAS[path]!
        const areas = areasOf(spec)
        if (spec.area === "core") continue
        // An array area opens with any one of its areas: reachable only through an area that is open to members.
        expect(areas.every((area) => (MEMBER_CLOSED_AREAS as readonly string[]).includes(area)), `${name} reaches ${path}`).toBe(false)
      }
    }
    // The areas the design names, spelled out: every procedure of these is refused to every member role.
    for (const path of published) {
      const spec = DEVICE_PROCEDURE_AREAS[path]!
      const areas = areasOf(spec)
      for (const closed of ["mac", "vault", "settings", "personal", "team", "devices", "hub"]) {
        if (areas.length === 1 && areas[0] === closed) {
          for (const role of Object.values(memberRoles)) expect(decideDeviceProcedure(role, spec).allowed, `${path} (${closed})`).toBe(false)
        }
      }
    }
  })

  it("pins the procedures a member can reach: a new one fails until it is reviewed", () => {
    const published = Object.keys(DEVICE_PROCEDURE_AREAS).sort()
    const reachable = new Set<string>()
    for (const role of Object.values(memberRoles)) for (const path of reachableBy(role, published)) reachable.add(path)
    const current = [...reachable].sort()
    if (process.env.UPDATE_MEMBER_SURFACE === "1") writeFileSync(FIXTURE, JSON.stringify(current, null, 2) + "\n")
    const pinned = JSON.parse(readFileSync(FIXTURE, "utf8")) as string[]
    expect(current.filter((path) => !pinned.includes(path)), "newly reachable by a member: review project scoping, then UPDATE_MEMBER_SURFACE=1").toEqual([])
    expect(pinned.filter((path) => !current.includes(path)), "no longer reachable: refresh the pin").toEqual([])
  })
})

/** Inserts a row, filling every NOT NULL column that has no default (the fixture names only what the test reads). */
function insertRow(sqlite: import("better-sqlite3").Database, table: string, values: Record<string, unknown>): void {
  const columns = sqlite.prepare(`SELECT name, type, "notnull" AS nn, dflt_value AS dflt FROM pragma_table_info('${table}')`).all() as Array<{ name: string; type: string; nn: number; dflt: string | null }>
  const row: Record<string, unknown> = { ...values }
  for (const column of columns) {
    if (column.name in row || !column.nn || column.dflt !== null) continue
    row[column.name] = /int/i.test(column.type) ? Date.now() : ""
  }
  const names = Object.keys(row)
  sqlite.prepare(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`).run(...names.map((name) => row[name]))
}

describe.skipIf(!process.versions.electron)("member denial on the real router and database", () => {
  let profileRoot = ""
  let work = ""
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- walking routers by path
  let serverRouter: any
  let ownerCaller: any
  let memberCaller: any
  let observerCaller: any
  let reachable: string[] = []
  let kinds: Record<string, string> = {}
  let memberRole: DeviceRole
  let memberId = ""
  let events: import("../../main/runtime/events").ReplayableEventSink

  const hiddenInput = {
    projectId: "zz-hidden-project", projectIds: ["zz-hidden-project"], chatId: "zz-hidden-chat", subChatId: "zz-hidden-sub", taskId: "zz-hidden-task",
    runId: "zz-hidden-run", id: "zz-hidden-project",
  }

  beforeAll(async () => {
    profileRoot = mkdtempSync(join(tmpdir(), "gora-member-denial-"))
    work = mkdtempSync(join(tmpdir(), "gora-member-work-"))
    const { installRuntime } = await import("../../main/runtime")
    const { createTestRuntime } = await import("../../main/runtime/testing")
    installRuntime(createTestRuntime({ profileRoot, paths: { home: join(profileRoot, "home-dir") } }))
    const dbModule = await import("../../main/lib/db")
    dbModule.initDatabase()
    const db = dbModule.getDatabase()
    const sqlite = dbModule.getSqlite()
    const { projects, chats, subChats } = dbModule
    const now = new Date()
    const dirs = { shared: join(work, "shared"), hidden: join(work, "hidden"), priv: join(work, "private") }
    for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true })
    writeFileSync(join(dirs.shared, "ZZ-SHARED-notes.txt"), "shared notes")
    writeFileSync(join(dirs.hidden, "ZZ-HIDDEN-secret.txt"), "hidden secret")
    writeFileSync(join(dirs.priv, "zz-private-plan.txt"), "private plan")
    const seed = [
      { key: "shared", id: "zz-shared-project", name: "ZZ-SHARED-PROJECT", path: dirs.shared, access: "all", visibility: "normal", mark: "SHARED" },
      { key: "hidden", id: "zz-hidden-project", name: "ZZ-HIDDEN-PROJECT", path: dirs.hidden, access: "owner", visibility: "normal", mark: "HIDDEN" },
      // Private AND shared with all: a private project is still never a member's.
      { key: "priv", id: "zz-private-project", name: "ZZ-HIDDEN-PRIVATE", path: dirs.priv, access: "all", visibility: "private", mark: "HIDDEN" },
    ]
    for (const entry of seed) {
      db.insert(projects).values({ id: entry.id, name: entry.name, path: entry.path, access: entry.access, visibility: entry.visibility, createdAt: now, updatedAt: now }).run()
      const base = entry.id.replace("-project", "")
      db.insert(chats).values({ id: `${base}-chat`, projectId: entry.id, name: `ZZ-${entry.mark}-CHAT`, createdAt: now, updatedAt: now }).run()
      db.insert(chats).values({ id: `${base}-orch`, projectId: entry.id, name: `ZZ-${entry.mark}-ORCH`, kind: "project", createdAt: now, updatedAt: now }).run()
      db.insert(subChats).values({ id: `${base}-sub`, chatId: `${base}-chat`, name: `ZZ-${entry.mark}-SUB`, messages: JSON.stringify([{ role: "user", content: `ZZ-${entry.mark}-MESSAGE` }]), createdAt: now, updatedAt: now }).run()
      insertRow(sqlite, "project_tasks", { id: `${base}-task`, project_id: entry.id, orchestrator_chat_id: `${base}-orch`, task_chat_id: `${base}-chat`, task_sub_chat_id: `${base}-sub`, title: `ZZ-${entry.mark}-TASK`, provider: "claude-code", status: "running", idempotency_key: `${base}-idem` })
      insertRow(sqlite, "runs", { id: `${base}-run`, client_message_id: `${base}-cm`, request_hash: "h", sub_chat_id: `${base}-sub`, chat_id: `${base}-chat`, target: "workspace", provider: "claude-code", status: "running", owner_epoch: 0, input_json: JSON.stringify({ text: `ZZ-${entry.mark}-RUN` }), accepted_at: Date.now() })
    }

    // Scanner gaps: one pattern seen in a shared project, one only in a project hidden from members.
    const { saveGapsState } = await import("../../main/lib/structure/scanner-gaps")
    const gap = (id: string, projectId: string, mark: string) => ({
      id, kind: "endpoint" as const, language: "ts", stacks: [], signature: `GET /${mark}`, count: 1, projects: 1, projectIds: [], seen: [], firstSeen: 1, lastSeen: 1, status: "open" as const,
      examples: [{ projectId, projectName: `ZZ-${mark}-PROJECT`, file: "a.ts", line: 1, snippet: `ZZ-${mark}-SNIPPET`, key: "k", name: "n" }],
    })
    saveGapsState({ v: 1, patterns: [gap("aaaaaaaaaaaaaaaa", "zz-shared-project", "SHARED"), gap("bbbbbbbbbbbbbbbb", "zz-hidden-project", "HIDDEN")] }, sqlite)

    const { DeviceRegistry } = await import("../auth")
    const { MemberStore } = await import("../members")
    const { createServerRouter } = await import("../router")
    const { createDeviceContext } = await import("../auth")
    const { createNodeEventSink } = await import("../../main/runtime/node/events")
    const registry = new DeviceRegistry({ sqlite })
    const members = new MemberStore({ sqlite, effects: { invalidateRoles: () => registry.invalidateRoles() } })
    const anna = members.createInvited({ name: "Anna", role: "member", createdBy: null })
    members.update(anna.id, {}, null)
    sqlite.prepare("UPDATE members SET status = 'active' WHERE id = ?").run(anna.id)
    const boris = members.createInvited({ name: "Boris", role: "observer", createdBy: null })
    sqlite.prepare("UPDATE members SET status = 'active' WHERE id = ?").run(boris.id)
    memberId = anna.id
    const ownerDevice = registry.create({ label: "Owner Mac", platform: "darwin" }).device
    const annaDevice = registry.create({ label: "Anna laptop", platform: "darwin", memberId: anna.id }).device
    const borisDevice = registry.create({ label: "Boris phone", platform: "android", memberId: boris.id }).device
    events = createNodeEventSink()
    serverRouter = createServerRouter({ registry, members, health: () => ({}) as never, events })
    const callerFor = (deviceId: string) => serverRouter.createCaller(createDeviceContext({ kind: "device", deviceId }, registry))
    ownerCaller = callerFor(ownerDevice.id)
    memberCaller = callerFor(annaDevice.id)
    observerCaller = callerFor(borisDevice.id)
    memberRole = registry.roleOf(annaDevice.id)!
    const procedures = serverRouter._def.procedures as Record<string, { _def: { type: string } }>
    kinds = Object.fromEntries(Object.entries(procedures).map(([path, procedure]) => [path, procedure._def.type]))
    const published = Object.keys(procedures).sort()
    reachable = published.filter((path) => decideDeviceProcedure(memberRole, DEVICE_PROCEDURE_AREAS[path]).allowed)
  }, 60_000)

  afterAll(async () => {
    const dbModule = await import("../../main/lib/db")
    try { dbModule.closeDatabase() } catch { /* already closed */ }
    rmSync(profileRoot, { recursive: true, force: true })
    rmSync(work, { recursive: true, force: true })
  })

  const call = (caller: any, path: string, input?: unknown): Promise<unknown> => {
    const fn = path.split(".").reduce((node: any, key) => node?.[key], caller) as (input?: unknown) => Promise<unknown>
    return Promise.race([
      (async () => {
        const result = await fn(input)
        const iterator = (result as { [Symbol.asyncIterator]?: () => AsyncIterator<unknown> } | null)?.[Symbol.asyncIterator]?.()
        if (iterator) await iterator.return?.()
        return result
      })(),
      new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 8_000)),
    ])
  }

  const text = (value: unknown): string => {
    try { return JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? String(v) : v instanceof Uint8Array ? "" : v)) ?? "" } catch { return "" }
  }
  const leaks = (value: unknown): string[] => {
    const body = text(value)
    return HIDDEN.filter((mark) => body.includes(mark))
  }

  it("reaches a sensible set: chats, project work and files, nothing else", () => {
    expect(reachable.length).toBeGreaterThan(150)
    expect(reachable).toContain("projects.list")
    expect(reachable).toContain("chats.list")
    for (const path of ["finance.list", "diary.list", "people.list", "vaultStore.list", "macExecutor.status", "runtime.team.overview", "runtime.access.setRole", "telegram.users"]) {
      expect(reachable, path).not.toContain(path)
    }
  })

  it("refuses the closed areas by role, as FORBIDDEN, before any body runs", async () => {
    const closed = Object.keys(DEVICE_PROCEDURE_AREAS).filter((path) => areasOf(DEVICE_PROCEDURE_AREAS[path]!).every((area) => (MEMBER_CLOSED_AREAS as readonly string[]).includes(area)) && kinds[path] !== undefined)
    expect(closed.length).toBeGreaterThan(300)
    const notRefused: string[] = []
    for (const path of closed) {
      for (const caller of [memberCaller, observerCaller]) {
        const error = await call(caller, path, undefined).then(() => null, (caught) => caught)
        if (!(error instanceof TRPCError && error.code === "FORBIDDEN")) notRefused.push(path)
      }
    }
    expect(notRefused).toEqual([])
  }, 180_000)

  it("refuses every reachable procedure an input that names a hidden project, chat, task, run or folder", async () => {
    const hiddenPaths = [join(work, "hidden"), join(work, "hidden", "ZZ-HIDDEN-secret.txt"), join(work, "private", "zz-private-plan.txt")]
    const notRefused: string[] = []
    for (const path of reachable) {
      if (path === "runtime.events") continue // the stream is checked on its own below
      const inputs: unknown[] = [hiddenInput, ...hiddenPaths.map((p) => ({ path: p, filePath: p, cwd: p, paths: [p] }))]
      for (const input of inputs) {
        const error = await call(memberCaller, path, input).then(() => null, (caught) => caught)
        const refused = error instanceof TRPCError && (error.code === "NOT_FOUND" || error.code === "FORBIDDEN")
        if (!refused) { notRefused.push(`${path} <- ${JSON.stringify(input).slice(0, 60)}`); break }
      }
    }
    expect(notRefused).toEqual([])
  }, 240_000)

  it("scanner gaps: a member sees only patterns of shared projects and cannot read or change a hidden one", async () => {
    const owner = (await call(ownerCaller, "structure.scannerGaps", undefined)) as { gaps: { id: string }[] }
    expect(owner.gaps.map((g) => g.id).sort()).toEqual(["aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb"])
    const member = (await call(memberCaller, "structure.scannerGaps", undefined)) as { gaps: { id: string }[]; open: number }
    expect(member.gaps.map((g) => g.id)).toEqual(["aaaaaaaaaaaaaaaa"])
    expect(member.open).toBe(1)
    expect(leaks(member)).toEqual([])
    const report = await call(memberCaller, "structure.scannerGapReport", { id: "bbbbbbbbbbbbbbbb" }).then(() => null, (caught) => caught)
    expect(report).toBeInstanceOf(TRPCError)
    const status = await call(memberCaller, "structure.setScannerGapStatus", { id: "bbbbbbbbbbbbbbbb", status: "ignored" }).then(() => null, (caught) => caught)
    expect(status).toBeInstanceOf(TRPCError)
    expect(((await call(ownerCaller, "structure.scannerGaps", undefined)) as { gaps: { id: string; status: string }[] }).gaps.find((g) => g.id === "bbbbbbbbbbbbbbbb")?.status).toBe("open")
    expect(await call(memberCaller, "structure.scannerGapReport", { id: "aaaaaaaaaaaaaaaa" })).toBeTruthy()
  })

  it("design canvas: a member reads the canvas of a shared project only, and never reaches the owner-only Figma import", async () => {
    for (const [path, input] of [
      ["design.canvasRev", {}], ["design.canvasMedia", { refs: ["media/a.png"] }], ["design.canvasLinkChecks", {}], ["designFigma.fontCss", {}],
    ] as const) {
      for (const id of ["zz-hidden-project", "zz-private-project"]) {
        const error = await call(memberCaller, path, { projectId: id, ...input }).then(() => null, (caught) => caught)
        expect(error, `${path} ${id}`).toBeInstanceOf(TRPCError)
        expect(["NOT_FOUND", "FORBIDDEN"], `${path} ${id}`).toContain((error as TRPCError).code)
      }
      expect(await call(ownerCaller, path, { projectId: "zz-hidden-project", ...input }).then(() => "ok", () => "err"), `${path} owner`).toBe("ok")
      expect(await call(memberCaller, path, { projectId: "zz-shared-project", ...input }).then(() => "ok", (e) => `${(e as TRPCError).code}`), `${path} shared`).toBe("ok")
    }
    const ownerOnly: Array<[string, unknown]> = [
      ["designFigma.tokenStatus", undefined], ["designFigma.inboxList", { projectId: "zz-shared-project" }],
      ["designFigma.inboxOutline", { projectId: "zz-shared-project", stamp: "20260101-000000" }],
      ["designFigma.linkOutline", { projectId: "zz-shared-project", url: "https://www.figma.com/design/abc123/x" }],
      ["designFigma.importProgress", { projectId: "zz-shared-project", jobId: "0123456789abcdef" }], ["designFigma.report", { projectId: "zz-shared-project" }],
    ]
    for (const [path, input] of ownerOnly) {
      for (const caller of [memberCaller, observerCaller]) {
        const error = await call(caller, path, input).then(() => null, (caught) => caught)
        expect(error, path).toBeInstanceOf(TRPCError)
        expect((error as TRPCError).code, path).toBe("FORBIDDEN")
      }
    }
    expect(await call(ownerCaller, "designFigma.tokenStatus", undefined)).toBeTruthy()
  })

  it("local models: removing a discovered connection is owner-only", async () => {
    for (const caller of [memberCaller, observerCaller]) {
      const error = await call(caller, "localModels.removeConnection", { id: "openai:x" }).then(() => null, (caught) => caught)
      expect(error).toBeInstanceOf(TRPCError)
      expect((error as TRPCError).code).toBe("FORBIDDEN")
    }
  })

  it("answers an observer exactly like a member where it comes to hidden projects", async () => {
    for (const path of ["projects.list", "chats.list"]) {
      expect(leaks(await call(observerCaller, path, undefined).catch(() => null)), path).toEqual([])
    }
    const error = await call(observerCaller, "chats.get", { id: "zz-hidden-chat" }).then(() => null, (caught) => caught)
    expect(error).toBeInstanceOf(TRPCError)
  })

  it("controls: the fixture does leak to the owner, and the member sees the shared project", async () => {
    const ownerList = text(await call(ownerCaller, "projects.list", undefined))
    expect(ownerList).toContain("ZZ-HIDDEN-PROJECT")
    expect(ownerList).toContain("ZZ-HIDDEN-PRIVATE")
    const memberList = text(await call(memberCaller, "projects.list", undefined))
    expect(memberList).toContain("ZZ-SHARED-PROJECT")
    expect(leaks(JSON.parse(memberList))).toEqual([])
  })

  it("no reachable query returns hidden data to a member where it returns it to the owner", async () => {
    const queries = reachable.filter((path) => kinds[path] === "query" && path !== "runtime.events")
    const inputs: unknown[] = [undefined, {}, { projectId: "zz-shared-project" }, { query: "ZZ", q: "ZZ", search: "ZZ", path: join(work, "shared") }, { limit: 200, offset: 0 }]
    const leaking: string[] = []
    let ownerHadData = 0
    let memberResolved = 0
    const ownerDataFrom = new Set<string>()
    const memberAnswered = new Set<string>()
    for (const path of queries) {
      for (const input of inputs) {
        const owner = await call(ownerCaller, path, input).then((value) => ({ value }), () => null)
        const member = await call(memberCaller, path, input).then((value) => ({ value }), () => null)
        if (member) { memberResolved += 1; memberAnswered.add(path) }
        if (owner && leaks(owner.value).length) { ownerHadData += 1; ownerDataFrom.add(path) }
        if (member && leaks(member.value).length) leaking.push(`${path} ${JSON.stringify(input)?.slice(0, 40)} -> ${leaks(member.value).join(",")}`)
      }
    }
    console.info(`[member-denial] ${queries.length} reachable queries, ${memberAnswered.size} answered the member; the owner's answer held hidden data in: ${[...ownerDataFrom].sort().join(", ")}`)
    // The control: enough of the surface actually ran, and enough of it really holds hidden data for the owner.
    expect(memberResolved).toBeGreaterThan(100)
    expect(ownerHadData).toBeGreaterThan(3)
    expect(leaking).toEqual([])
  }, 300_000)

  it("the event stream drops events that name a hidden project, chat, task or folder, and keeps the shared ones", async () => {
    const seen: string[] = []
    const stream = await memberCaller.runtime.events({})
    const subscription = stream.subscribe({ next: (message: { type: string; event?: { channel: string; payload: Record<string, unknown> } }) => { if (message.type === "event") seen.push(text(message.event!.payload)) } })
    events.publish("runs:changed", { chatId: "zz-hidden-chat", marker: "ZZ-HIDDEN-1" })
    events.publish("runs:changed", { chatId: "zz-private-chat", marker: "ZZ-HIDDEN-2" })
    events.publish("workspace:changed", { projectId: "zz-hidden-project", marker: "ZZ-HIDDEN-3" })
    events.publish("file-changed", { filePath: join(work, "hidden", "ZZ-HIDDEN-secret.txt"), marker: "ZZ-HIDDEN-4" })
    events.publish("runs:changed", { nested: { taskId: "zz-hidden-task" }, marker: "ZZ-HIDDEN-5" })
    events.publish("life:changed", { marker: "ZZ-HIDDEN-6" }) // personal: the whole channel is closed to a member
    events.publish("servers:changed", { marker: "ZZ-HIDDEN-7" }) // settings
    events.publish("some:unknown:channel", { marker: "ZZ-HIDDEN-8" })
    events.publish("runs:changed", { chatId: "zz-shared-chat", marker: "ZZ-SHARED-OK" })
    events.publish("workspace:changed", { projectId: "zz-shared-project", marker: "ZZ-SHARED-OK-2" })
    subscription.unsubscribe()
    expect(seen.join(" ")).not.toContain("ZZ-HIDDEN")
    expect(seen.join(" ")).toContain("ZZ-SHARED-OK")
    expect(seen.join(" ")).toContain("ZZ-SHARED-OK-2")
  })

  it("the replay of retained events is filtered the same way", async () => {
    const replayed: string[] = []
    const stream = await memberCaller.runtime.events({ afterSeq: 0 })
    const subscription = stream.subscribe({ next: (message: { type: string; events?: Array<{ payload: unknown }> }) => { if (message.type === "replay") replayed.push(text(message.events)) } })
    subscription.unsubscribe()
    expect(replayed.join(" ")).not.toContain("ZZ-HIDDEN")
    expect(replayed.join(" ")).toContain("ZZ-SHARED-OK")
  })

  it("file checks (files, terminal, the file index, /files) open the shared project and nothing else", async () => {
    const { isPathInScope } = await import("../../main/lib/device-file-scope")
    const permissions = permissionsOf(memberRole)
    expect(permissions.memberId).toBe(memberId)
    expect(isPathInScope(join(work, "shared", "ZZ-SHARED-notes.txt"), "projects", permissions)).toBe(true)
    expect(isPathInScope(join(work, "hidden", "ZZ-HIDDEN-secret.txt"), "projects", permissions)).toBe(false)
    expect(isPathInScope(join(work, "private", "zz-private-plan.txt"), "projects", permissions)).toBe(false)
    // The owner's own scope (no member) still reaches the hidden, non-private project's folder.
    expect(isPathInScope(join(work, "hidden", "ZZ-HIDDEN-secret.txt"), "projects", { ...permissions, memberId: undefined })).toBe(true)
  })

  it("the HTTP decision for /files, /assets and /vault-objects follows the member's areas", async () => {
    const { decideDeviceHttpPath } = await import("../../shared/device-roles")
    expect(decideDeviceHttpPath(memberRole, "/vault-objects", "GET").allowed).toBe(false)
    expect(decideDeviceHttpPath(memberRole, "/executor", "POST").allowed).toBe(false)
    expect(decideDeviceHttpPath(memberRole, "/files", "GET").allowed).toBe(true)
    expect(decideDeviceHttpPath(memberRole, "/files", "POST").allowed).toBe(true)
    expect(decideDeviceHttpPath(memberRole, "/voice/clones", "POST").allowed).toBe(false)
  })

  it("the owner's own device is untouched: no member restriction, full surface", async () => {
    const ownerList = await call(ownerCaller, "runtime.team.overview", undefined).catch((error) => error)
    expect(ownerList).not.toBeInstanceOf(TRPCError)
    expect((ownerList as { members: unknown[] }).members.length).toBeGreaterThanOrEqual(3)
  })
})
