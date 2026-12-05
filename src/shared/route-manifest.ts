/**
 * Where a procedure runs (add-server-runtime plan §4.2).
 *
 *  - "server": the headless server publishes it; the desktop forwards to the
 *    server when connected. This is the default: a procedure without metadata
 *    is a server procedure.
 *  - "desktop-local": native work on the Mac (dialogs, Finder, the launch
 *    directory, the runtime target itself). Never published by the server.
 *  - "split": a desktop half on the Mac (picker, browser, save to ~/Downloads)
 *    plus a server call. The desktop halves live in
 *    src/main/server-connection/split; the server publishes only the split
 *    procedures listed in SPLIT_SERVER_HALVES.
 *
 * The classification is procedure metadata: `.meta({ runsOn })` on the
 * procedure (`desktopLocalProcedure` / `splitProcedure` in
 * src/main/lib/trpc/index.ts). The manifest itself is generated from the
 * router by `buildRouteManifest` (src/main/lib/trpc/route-manifest.ts), so
 * every real procedure is classified and no stale path can exist.
 */
export type RouteClass = "server" | "desktop-local" | "split"

export const ROUTE_CLASSES: readonly RouteClass[] = ["server", "desktop-local", "split"]

/** A procedure without `runsOn` metadata runs on the server. */
export const DEFAULT_ROUTE_CLASS: RouteClass = "server"

/** tRPC procedure metadata (`initTRPC.meta<ProcedureMeta>()`). */
export interface ProcedureMeta {
  /** Where the procedure runs; omitted means "server". */
  runsOn?: RouteClass
}

/** Procedure path → class, as `buildRouteManifest` produces it. */
export type RouteManifest = Readonly<Record<string, RouteClass>>

/**
 * Split procedures whose server half is the procedure itself (S16): their
 * inputs already carry ids / committed `uploadId`s (never a Mac path — a
 * device's path input is refused by the procedure), and the native step
 * (picker, browser, Finder) degrades to a CapabilityError or an
 * `opened: false` answer on the server, which the desktop half performs on
 * the Mac. `pickServerProcedures` publishes these next to the "server"
 * entries. The other split procedures have dedicated server procedures
 * (`projects.create`/`listServerDirectories`, `diary.importMarkdownFiles`/
 * `exportMarkdownBundle`, `claude.beginMcpOAuth`/`completeMcpOAuth`).
 */
export const SPLIT_SERVER_HALVES: ReadonlySet<string> = new Set([
  "projects.locateAndAddProject", // with `path` (confined); the picker variant fails on the server
  "projects.uploadIcon", // with `uploadId`
  "chats.exportChat", // content only; the renderer saves the download itself
  "claude.getMcpAuthStatus", // reads the server's ~/.claude.json
  "diary.addAttachment", // with `uploadId` / `dataBase64`; `sourcePath` is refused for devices
  "spaceLibrary.sourcesImport", // with `uploadId`
  "spaceLibrary.sourceOpen", // answers `opened: false` plus the url / asset id
  "changes.createPR", // git push here; `opened: false` lets the Mac open the compare URL
])

/** True when the headless server publishes `path` under this manifest. */
export function isPublishedOnServer(path: string, manifest: RouteManifest): boolean {
  if (!Object.hasOwn(manifest, path)) return false
  const classification = manifest[path]
  return classification === "server" || (classification === "split" && SPLIT_SERVER_HALVES.has(path))
}

/**
 * Procedures that return decrypted secrets. The server withholds every path
 * listed here from its published manifest, whatever its class above. Empty
 * since the last two token-returning procedures were removed; a procedure that
 * must return a secret to its caller is listed here instead of being published.
 */
export const SERVER_SECRET_RETURNING: readonly string[] = []
