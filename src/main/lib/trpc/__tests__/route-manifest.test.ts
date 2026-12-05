/**
 * Walks the real app router without executing its procedures. For checkouts
 * whose native modules require Electron's ABI, run with:
 * ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron node_modules/vitest/vitest.mjs \
 *   run src/main/lib/trpc/__tests__/route-manifest.test.ts
 *
 * The manifest is generated from the procedures' `runsOn` metadata
 * (src/shared/route-manifest.ts). `fixtures/route-manifest.7a58ad5.json` is
 * the hand-written manifest of the commit that introduced the metadata; the
 * equivalence test keeps the generated manifest identical to it on every
 * path that still exists, so the server publishes exactly what it did.
 */
import { initTRPC } from "@trpc/server"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import {
  ROUTE_CLASSES,
  SERVER_SECRET_RETURNING,
  SPLIT_SERVER_HALVES,
  isPublishedOnServer,
  type RouteClass,
} from "../../../../shared/route-manifest"
import { pickServerProcedures } from "../pick-server-procedures"
import { buildRouteManifest, getAppRouteManifest, routeClassOf } from "../route-manifest"
import { createAppRouter } from "../routers"

const appRouter = createAppRouter()
const procedures = appRouter._def.procedures
const procedurePaths = Object.keys(procedures).sort()
const manifest = buildRouteManifest(appRouter)

type Baseline = {
  commit: string
  manifest: Record<string, RouteClass>
  splitServerHalves: string[]
  secretReturning: string[]
  publishedOnServer: string[]
}
const baseline = JSON.parse(
  readFileSync(join(__dirname, "fixtures", "route-manifest.7a58ad5.json"), "utf8"),
) as Baseline

// Keep native boundaries explicit, independent of the metadata being tested.
const desktopOnly = [
  "external.openInFinder",
  "external.openInApp",
  "external.copyPath",
  "external.openFileInEditor",
  "external.openExternal",
  "projects.getLaunchDirectory",
  "debug.openUserDataFolder",
  "macExecutorLocal.status",
  "finder.driveStatus",
  "finder.privateMount",
] as const

const splitOnly = [
  "projects.openFolder",
  "projects.locateAndAddProject",
  "projects.pickCloneDestination",
  "projects.uploadIcon",
  "projects.importFromMac",
  "projects.importProgress",
  "macMirror.scan",
  "macMirror.approve",
  "chats.exportChat",
  "claude.startMcpOAuth",
  "claude.getMcpAuthStatus",
  "providerConnect.openUrl",
  "diary.markdownImport",
  "diary.markdownExport",
  "diary.addAttachment",
  "spaceLibrary.sourcesImport",
  "spaceLibrary.sourceOpen",
  "fileManager.pickUploads",
  "fileManager.upload",
  "fileManager.uploadProgress",
  "fileManager.download",
  "changes.createPR",
  "studio.uploadAudioInput",
] as const

describe("route manifest (generated from procedure metadata)", () => {
  it("classifies every real procedure, and nothing else", () => {
    expect(procedurePaths.length).toBeGreaterThan(0)
    expect(Object.keys(manifest).sort()).toEqual(procedurePaths)
    for (const [path, classification] of Object.entries(manifest)) {
      expect(ROUTE_CLASSES, path).toContain(classification)
    }
    for (const path of procedurePaths) {
      expect(routeClassOf(Reflect.get(procedures, path))).toBe(manifest[path])
    }
    expect(getAppRouteManifest()).toEqual(manifest)
    expect(Object.isFrozen(getAppRouteManifest())).toBe(true)
  })

  it("refuses metadata that is not a route class", () => {
    const t = initTRPC.meta<{ runsOn?: string }>().create()
    const source = t.router({ odd: t.procedure.meta({ runsOn: "somewhere" }).query(() => 1) })
    expect(() => buildRouteManifest(source)).toThrow(/not a route class/)
  })

  it("keeps the hand-written manifest of the start commit (equivalence proof)", () => {
    const shared = Object.keys(baseline.manifest).filter((path) => Object.hasOwn(manifest, path))
    const differing = shared
      .filter((path) => baseline.manifest[path] !== manifest[path])
      .map((path) => ({ path, was: baseline.manifest[path], now: manifest[path] }))
    expect(differing).toEqual([])
    expect(shared.length).toBeGreaterThan(500)

    // Every exception (non-server class) the start commit knew is still an exception,
    // and every exception today was one at the start commit (new exceptions are
    // a deliberate change: add them to the fixture).
    const exceptions = (source: Record<string, RouteClass>) =>
      Object.entries(source)
        .filter(([, classification]) => classification !== "server")
        .map(([path]) => path)
        .sort()
    expect(exceptions(manifest)).toEqual(exceptions(baseline.manifest).filter((path) => Object.hasOwn(manifest, path)))

    // The server's effective published set is identical on the shared paths.
    const publishedNow = procedurePaths.filter((path) => isPublishedOnServer(path, manifest))
    const publishedBaseline = baseline.publishedOnServer.filter((path) => Object.hasOwn(manifest, path))
    expect(publishedNow.filter((path) => Object.hasOwn(baseline.manifest, path))).toEqual(publishedBaseline)

    expect([...SPLIT_SERVER_HALVES].sort()).toEqual(baseline.splitServerHalves)
    expect([...SERVER_SECRET_RETURNING].sort()).toEqual(baseline.secretReturning)
  })

  it("keeps desktop operations and split procedures without a server half off the server", () => {
    const picked = pickServerProcedures(appRouter, manifest)
    for (const path of desktopOnly) {
      expect(procedurePaths).toContain(path)
      expect(manifest[path], path).toBe("desktop-local")
      expect(Object.hasOwn(picked._def.procedures, path), path).toBe(false)
    }
    for (const path of splitOnly) {
      expect(procedurePaths).toContain(path)
      expect(manifest[path], path).toBe("split")
      // S16: only the split procedures whose server half is the procedure itself are published.
      expect(Object.hasOwn(picked._def.procedures, path), path).toBe(SPLIT_SERVER_HALVES.has(path))
    }
    expect(Object.values(manifest).filter((classification) => classification === "split").length).toBe(splitOnly.length)
    for (const path of SPLIT_SERVER_HALVES) {
      expect(manifest[path], path).toBe("split")
      expect(procedurePaths).toContain(path)
    }
    // Every external.*, finder.*, macExecutorLocal.* and previewHost.* procedure stays on the Mac.
    for (const path of procedurePaths) {
      if (/^(external|finder|macExecutorLocal|previewHost)\./.test(path)) expect(manifest[path], path).toBe("desktop-local")
    }
    // Pickers never run on the server: their server halves are dedicated procedures.
    for (const path of ["projects.openFolder", "projects.pickCloneDestination", "diary.markdownImport", "diary.markdownExport", "claude.startMcpOAuth"]) {
      expect(Object.hasOwn(picked._def.procedures, path), path).toBe(false)
    }
    for (const path of ["projects.listServerDirectories", "diary.importMarkdownFiles", "diary.exportMarkdownBundle", "claude.beginMcpOAuth", "claude.completeMcpOAuth", "claude.getMcpOAuthFlow"]) {
      expect(manifest[path], path).toBe("server")
      expect(Object.hasOwn(picked._def.procedures, path), path).toBe(true)
    }
    const forbidden = [
      /^external\./,
      /^debug\..*(window|devtools|dialog|picker|clipboard|reveal)/i,
      /(^|\.)(clipboard\w*|pick\w*|\w*dialog\w*|reveal\w*)(\.|$)/i,
      /(^|\.)(companion|controlPlane|desktopControl)(\.|$)/i,
      /^control[.:]/,
    ]
    for (const path of Object.keys(picked._def.procedures)) {
      for (const pattern of forbidden) expect(path).not.toMatch(pattern)
    }
  })

  it("picks exactly the server procedures without changing the source router", () => {
    const originalDef = appRouter._def
    const originalRecord = appRouter._def.record
    const originalEntries = Object.entries(procedures)
    const picked = pickServerProcedures(appRouter, manifest)
    expect(picked).not.toBe(appRouter)
    expect(picked._def).not.toBe(originalDef)
    expect(picked._def.procedures).not.toBe(procedures)
    expect(Object.keys(picked._def.procedures).sort()).toEqual(
      procedurePaths.filter(
        (path) => manifest[path] === "server" || (manifest[path] === "split" && SPLIT_SERVER_HALVES.has(path)),
      ),
    )
    for (const [path, procedure] of Object.entries(picked._def.procedures)) {
      expect(procedure, path).toBe(Reflect.get(procedures, path))
    }
    expect(appRouter._def).toBe(originalDef)
    expect(appRouter._def.record).toBe(originalRecord)
    expect(Object.entries(procedures)).toEqual(originalEntries)
    expect(picked._def._config).toBe(appRouter._def._config)
  })

  it("lists only real procedures as secret-returning, and no token getter is published", () => {
    expect(new Set(SERVER_SECRET_RETURNING).size).toBe(SERVER_SECRET_RETURNING.length)
    for (const path of SERVER_SECRET_RETURNING) {
      expect(procedurePaths).toContain(path)
    }
    for (const removed of ["claudeCode.getToken", "claudeCode.getSystemToken", "anthropicAccounts.getActiveToken"]) {
      expect(procedurePaths, removed).not.toContain(removed)
      expect(manifest, removed).not.toHaveProperty(removed)
    }
  })
})

describe("pickServerProcedures", () => {
  it("preserves nested callers and middleware, and denies unclassified routes", async () => {
    const t = initTRPC.context<{ label: string }>().create()
    const procedure = t.procedure.use(({ ctx, next }) =>
      next({ ctx: { ...ctx, label: `checked:${ctx.label}` } }),
    )
    const source = t.router({
      nested: t.router({
        tools: t.router({
          inspect: procedure.query(({ ctx }) => ctx.label),
          local: procedure.mutation(() => "local"),
          split: procedure.mutation(() => "split"),
          unclassified: procedure.query(() => "unclassified"),
        }),
      }),
    })
    const manifest: Record<string, RouteClass> = {
      "nested.tools.inspect": "server",
      "nested.tools.local": "desktop-local",
      "nested.tools.split": "split",
      "stale.procedure": "server",
    }
    const picked = pickServerProcedures(source, Object.freeze(manifest))
    expect(Object.keys(picked._def.procedures)).toEqual(["nested.tools.inspect"])
    const caller = picked.createCaller({ label: "test" }) as unknown as {
      nested: { tools: { inspect: () => Promise<string>; local: () => Promise<string> } }
    }
    await expect(caller.nested.tools.inspect()).resolves.toBe("checked:test")
    await expect(caller.nested.tools.local()).rejects.toMatchObject({ code: "NOT_FOUND" })
    expect(Object.keys(source._def.procedures)).toHaveLength(4)
  })

  it("can produce an empty router", () => {
    const picked = pickServerProcedures(appRouter, {})
    expect(Object.keys(picked._def.procedures)).toEqual([])
  })

  it("preserves valid dotted keys that also prefix another procedure", async () => {
    const t = initTRPC.create()
    const a = t.procedure.query(() => "a")
    const ab = t.procedure.query(() => "a.b")
    const source = t.router({ a, "a.b": ab })
    const originalKeys = Reflect.ownKeys(a)
    const picked = pickServerProcedures(source, { a: "server", "a.b": "server" })
    expect(Reflect.ownKeys(a)).toEqual(originalKeys)
    expect(Object.keys(picked._def.procedures).sort()).toEqual(["a", "a.b"])
    const caller = picked.createCaller({}) as unknown as {
      a: () => Promise<string>
      "a.b": () => Promise<string>
    }
    await expect(caller.a()).resolves.toBe("a")
    await expect(caller["a.b"]()).resolves.toBe("a.b")
  })

  it("builds a manifest from any router's metadata, server by default", () => {
    const t = initTRPC.meta<{ runsOn?: RouteClass }>().create()
    const source = t.router({
      plain: t.procedure.query(() => 1),
      mac: t.procedure.meta({ runsOn: "desktop-local" }).mutation(() => 2),
      nested: t.router({ half: t.procedure.meta({ runsOn: "split" }).query(() => 3) }),
    })
    expect(buildRouteManifest(source)).toEqual({ mac: "desktop-local", "nested.half": "split", plain: "server" })
  })
})
