/** Which front-end apps the repository holds and which stacks each one uses (from package.json and folder conventions; no AST). */
import { posix } from "node:path"
import { slug } from "../../../../shared/structure"
import type { ScanStack } from "../../../../shared/design-scan"
import type { AppRoot, ScanFile } from "./types"

const NEXT_CONFIG_RE = /^next\.config\.(js|mjs|cjs|ts|mts)$/
const VITE_CONFIG_RE = /^vite\.config\.(js|mjs|cjs|ts|mts)$/
const TAILWIND4_CSS_RE = /@import\s+["']tailwindcss(?:\/[^"']*)?["']|@theme\b|@tailwind\s+(?:base|components|utilities)\b/

const majorOf = (range: string): number | null => {
  const m = /(\d+)(?:\.|\b)/.exec(range.replace(/^[^\d]*/, ""))
  return m ? Number(m[1]) : null
}

export interface DetectInput {
  files: readonly ScanFile[]
  text: (rel: string) => string | undefined
  manifestApps?: readonly { id: string; dir?: string }[]
}

const dirOf = (rel: string) => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "")
const normDir = (d: string | undefined) => (d ?? "").replace(/^\.\//, "").replace(/^\.$/, "").replace(/\/+$/, "")
const within = (rel: string, dir: string) => dir === "" || rel === dir || rel.startsWith(`${dir}/`)

/** The `app`/`pages` roots Next reads: `<dir>/app` or `<dir>/src/app`, same for `pages`; only folders that hold files. */
export function nextRoots(appDir: string, files: readonly ScanFile[]): { appDirs: string[]; pagesDirs: string[] } {
  const join = (...p: string[]) => p.filter(Boolean).join("/")
  const has = (dir: string) => files.some((f) => f.path.startsWith(`${dir}/`))
  const appDirs = [join(appDir, "app"), join(appDir, "src", "app")].filter(has)
  const pagesDirs = [join(appDir, "pages"), join(appDir, "src", "pages")].filter(has)
  return { appDirs, pagesDirs }
}

export function detectApps(input: DetectInput): AppRoot[] {
  const { files, text } = input
  const packages = files.filter((f) => f.kind === "package")
  const apps: AppRoot[] = []
  const claimedDirs: string[] = []
  const cssIsTailwind4 = (dir: string) => files.some((f) => f.kind === "style" && within(f.path, dir) && TAILWIND4_CSS_RE.test(text(f.path) ?? ""))
  // deepest packages first: a file belongs to the closest package.json
  const sorted = [...packages].sort((a, b) => dirOf(b.path).length - dirOf(a.path).length)
  for (const pkg of sorted) {
    let json: Record<string, unknown>
    try { json = JSON.parse(text(pkg.path) ?? "{}") as Record<string, unknown> } catch { continue }
    if (!json || typeof json !== "object") continue
    const dir = dirOf(pkg.path)
    const deps = { ...(json.dependencies as object | undefined), ...(json.devDependencies as object | undefined) } as Record<string, string>
    const siblings = files.filter((f) => within(f.path, dir) && !claimedDirs.some((c) => c !== dir && within(f.path, c)))
    const names = new Set(siblings.map((f) => f.path.slice(dir ? dir.length + 1 : 0)))
    const has = (re: RegExp) => [...names].some((n) => !n.includes("/") && re.test(n))
    const stacks: ScanStack[] = []
    const roots = nextRoots(dir, siblings)
    const isNext = "next" in deps || has(NEXT_CONFIG_RE)
    if (isNext && roots.appDirs.length) stacks.push("next-app")
    if (isNext && roots.pagesDirs.length) stacks.push("next-pages")
    const rr = Object.keys(deps).some((d) => d === "react-router" || d === "react-router-dom" || d === "@react-router/dev" || d === "@react-router/node" || d === "@react-router/fs-routes")
    if (rr && "react" in deps) stacks.push("react-router")
    const tw = deps.tailwindcss
    if ((tw && (majorOf(tw) ?? 0) >= 4) || Object.keys(deps).some((d) => d === "@tailwindcss/vite" || d === "@tailwindcss/postcss" || d === "@tailwindcss/cli") || (tw !== undefined && cssIsTailwind4(dir))) stacks.push("tailwind4")
    const isApp = isNext || rr || ("react" in deps && (has(VITE_CONFIG_RE) || "vite" in deps))
    if (!isApp && !stacks.includes("tailwind4")) continue
    if (!isApp) continue
    claimedDirs.push(dir)
    const packageName = typeof json.name === "string" && json.name ? json.name : undefined
    apps.push({ id: "", name: packageName ?? (dir ? posix.basename(dir) : "app"), dir, ...(packageName ? { packageName } : {}), stacks, deps, next: roots })
  }
  apps.sort((a, b) => (a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0))
  // ids: the manifest's app by dir, else the only manifest app when there is one scanned app, else a slug of the name (unique)
  const manifest = input.manifestApps ?? []
  const used = new Set<string>()
  for (const app of apps) {
    const m = manifest.find((a) => normDir(a.dir) === app.dir) ?? (apps.length === 1 && manifest.length === 1 ? manifest[0] : undefined)
    let id = m?.id ?? (slug((app.packageName ?? "").replace(/^@[^/]+\//, "")) || slug(posix.basename(app.dir)) || "web")
    if (!m && !app.dir) id = slug((app.packageName ?? "").replace(/^@[^/]+\//, "")) || "web"
    let n = 2
    const base = id
    while (used.has(id)) id = `${base}-${n++}`
    used.add(id)
    app.id = id.slice(0, 48)
  }
  return apps
}
