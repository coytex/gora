/**
 * How to start a project's preview, found without a model: fast and offline.
 *
 * Order: the saved recipe (`.gora/preview.json`), then `.claude/launch.json`,
 * then the common stacks. A stack's command already carries the framework's own
 * port and host flags (`{port}`, `{host}` are filled in by the runner), so the
 * dev server binds the port the runner allocated and the preview proxy can reach
 * it. The only thing run is a one-off probe for Python tooling; nothing touches the network.
 *
 * Not found: `nothing` with the reason the owner is told («это библиотека без
 * веб-интерфейса»), or `unknown` when the folder looks like an app we have no
 * recipe for (the AI helper can look at it).
 */
import { execFile } from "node:child_process"
import { readdir, readFile, stat } from "node:fs/promises"
import { delimiter } from "node:path"
import { join, relative } from "node:path"
import type { PreviewNothingReason, PreviewRecipeSource } from "../../../shared/preview-runner"
import { isInside, loadRecipe, type PreviewRecipe } from "./recipe"

export type Detection =
  | { kind: "recipe"; source: PreviewRecipeSource; recipe: PreviewRecipe; label: string }
  | { kind: "nothing"; reason: PreviewNothingReason; warning?: string }

type PackageManager = "npm" | "pnpm" | "yarn" | "bun"
type Framework = "vite" | "next" | "nuxt" | "astro" | "expo" | "cra" | "webpack" | "ng" | "parcel" | "gatsby" | "generic"

const FRAMEWORK_LABEL: Record<Framework, string> = {
  vite: "Vite", next: "Next.js", nuxt: "Nuxt", astro: "Astro", expo: "Expo", cra: "Create React App",
  webpack: "webpack", ng: "Angular", parcel: "Parcel", gatsby: "Gatsby", generic: "Node",
}

/** The framework's own port and host flags, appended to the script. */
const FRAMEWORK_FLAGS: Record<Framework, string[]> = {
  vite: ["--port", "{port}", "--host", "{host}", "--strictPort"],
  next: ["-p", "{port}", "-H", "{host}"],
  nuxt: ["--port", "{port}", "--host", "{host}"],
  astro: ["--port", "{port}", "--host", "{host}"],
  expo: ["--port", "{port}"],
  cra: [],
  webpack: ["--port", "{port}", "--host", "{host}"],
  ng: ["--port", "{port}", "--host", "{host}"],
  parcel: ["--port", "{port}", "--host", "{host}"],
  gatsby: ["-p", "{port}", "-H", "{host}"],
  generic: [],
}

const NODE_ENV_NAMES = ["PORT", "HOST", "HOSTNAME"]
const SCRIPT_ORDER = ["dev", "develop", "start:dev", "serve", "start", "preview"]
/**
 * A React Native or Expo project: the preview is its WEB target (react-native-web, `expo start --web`), the quick check next
 * to the phone emulator. Metro itself (`react-native start`) serves no page, so a plain `start` is never taken for a bare
 * React Native app; an Expo `start`/`dev` gets `--web`.
 */
const NATIVE_SCRIPT_ORDER = ["web", "preview:ui", "preview:web", "dev:web", "web:dev", "start:web"]
const MONOREPO_PARENTS = ["apps", "packages", "examples"]
const FRONTEND_DIRS = ["web", "frontend", "client", "app", "site", "ui", "www", "website"]

interface PackageJson {
  name?: string
  scripts?: Record<string, string>
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  bin?: unknown
  main?: unknown
  module?: unknown
  exports?: unknown
  types?: unknown
  workspaces?: unknown
  packageManager?: string
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

async function readText(path: string, limit = 200_000): Promise<string | null> {
  try {
    const text = await readFile(path, "utf8")
    return text.length > limit ? text.slice(0, limit) : text
  } catch {
    return null
  }
}

async function readJson<T>(path: string): Promise<T | null> {
  const text = await readText(path, 1_000_000)
  if (text === null) return null
  try {
    const value = JSON.parse(text)
    return value && typeof value === "object" ? (value as T) : null
  } catch {
    return null
  }
}

async function listDir(path: string): Promise<string[]> {
  try {
    return await readdir(path)
  } catch {
    return []
  }
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

function frameworkOf(pkg: PackageJson, body: string): Framework {
  const byBody: Array<[RegExp, Framework]> = [
    [/\bnext\b/, "next"],
    [/\b(nuxt|nuxi)\b/, "nuxt"],
    [/\bastro\b/, "astro"],
    [/\bexpo\b/, "expo"],
    [/react-scripts/, "cra"],
    [/\bremix\s+vite|\bvite\b|svelte-kit/, "vite"],
    [/webpack(-dev-server|\s+serve)/, "webpack"],
    [/\bng\s+serve\b/, "ng"],
    [/\bparcel\b/, "parcel"],
    [/\bgatsby\b/, "gatsby"],
  ]
  for (const [pattern, framework] of byBody) if (pattern.test(body)) return framework
  return "generic"
}

function hasWebDependency(pkg: PackageJson): boolean {
  const deps = { ...pkg.dependencies, ...pkg.devDependencies }
  return ["vite", "next", "nuxt", "astro", "expo", "react-scripts", "webpack-dev-server", "@angular/cli", "parcel", "gatsby", "@sveltejs/kit", "@remix-run/dev", "express", "fastify", "koa", "hono", "@nestjs/core", "http-server", "serve"].some((name) => name in deps)
}

async function packageManagerFor(dir: string, pkg: PackageJson | null): Promise<PackageManager> {
  if (await exists(join(dir, "pnpm-lock.yaml"))) return "pnpm"
  if (await exists(join(dir, "yarn.lock"))) return "yarn"
  if ((await exists(join(dir, "bun.lockb"))) || (await exists(join(dir, "bun.lock")))) return "bun"
  if (await exists(join(dir, "package-lock.json"))) return "npm"
  const declared = pkg?.packageManager?.split("@")[0]
  if (declared === "pnpm" || declared === "yarn" || declared === "bun" || declared === "npm") return declared
  return "npm"
}

function scriptCommand(manager: PackageManager, script: string, extra: string[]): string[] {
  if (manager === "npm") return extra.length ? ["npm", "run", script, "--", ...extra] : ["npm", "run", script]
  if (manager === "yarn") return ["yarn", script, ...extra]
  return [manager, "run", script, ...extra]
}

function installCommand(manager: PackageManager): string[] {
  if (manager === "npm") return ["npm", "install", "--no-audit", "--no-fund"]
  return [manager, "install"]
}

/**
 * The install a Node project needs before it can start when its recipe names none: a launcher written in a folder that
 * had its dependencies, now run in a fresh copy of a chat. null when there is no package.json with a lockfile, or
 * node_modules is already there.
 */
export async function missingNodeInstall(root: string, options: { evenIfPresent?: boolean } = {}): Promise<string[] | null> {
  if (!(await exists(join(root, "package.json")))) return null
  if (!options.evenIfPresent && (await exists(join(root, "node_modules")))) return null
  const locks = ["pnpm-lock.yaml", "yarn.lock", "bun.lockb", "bun.lock", "package-lock.json"]
  let locked = false
  for (const lock of locks) if (await exists(join(root, lock))) locked = true
  if (!locked) return null
  return installCommand(await packageManagerFor(root, null))
}

/** The directory (project root or an ancestor inside it) holding the lockfile an install must run in. */
async function installRootFor(root: string, dir: string): Promise<string> {
  let current = dir
  for (let depth = 0; depth < 4; depth += 1) {
    for (const lock of ["pnpm-lock.yaml", "yarn.lock", "bun.lockb", "bun.lock", "package-lock.json"]) {
      if (await exists(join(current, lock))) return current
    }
    if (current === root) break
    const parent = join(current, "..")
    if (!isInside(root, parent)) break
    current = parent
  }
  return dir
}

function relCwd(root: string, dir: string): string | undefined {
  const rel = relative(root, dir)
  return rel && rel !== "." ? rel : undefined
}

async function nodeRecipeAt(root: string, dir: string): Promise<{ recipe: PreviewRecipe; label: string } | null> {
  const pkg = await readJson<PackageJson>(join(dir, "package.json"))
  if (!pkg?.scripts) return null
  let script: string | null = null
  const nativeDeps = { ...pkg.dependencies, ...pkg.devDependencies }
  const native = "react-native" in nativeDeps || "expo" in nativeDeps
  const order = native ? [...NATIVE_SCRIPT_ORDER, ...SCRIPT_ORDER.filter((name) => (name !== "start" && name !== "start:dev") || "expo" in nativeDeps)] : SCRIPT_ORDER
  for (const name of order) {
    const body = pkg.scripts[name]
    if (typeof body !== "string" || !body.trim()) continue
    // A production start/preview needs a build that may not exist: only offered when the output is there.
    if (/\b(next\s+start|vite\s+preview|nuxt\s+(start|preview)|nuxi\s+preview|astro\s+preview|svelte-kit\s+preview|remix-serve)\b/.test(body)) {
      const built = [".next", "dist", "build", ".output", ".nuxt"]
      let found = false
      for (const out of built) found ||= await exists(join(dir, out))
      if (!found) continue
    }
    script = name
    break
  }
  if (!script) return null
  const body = pkg.scripts[script]!
  // expo: the web script is the one that serves a page
  if (frameworkOf(pkg, body) === "expo" && typeof pkg.scripts.web === "string") script = "web"
  const framework = frameworkOf(pkg, pkg.scripts[script]!)
  if (framework === "generic" && !hasWebDependency(pkg) && !/\b(serve|server|http|listen)\b/i.test(pkg.scripts[script]!) && script !== "dev") return null
  const manager = await packageManagerFor(await installRootFor(root, dir), pkg)
  const installRoot = await installRootFor(root, dir)
  // Expo's own start serves the native bundler only: the web target needs --web
  const flags = framework === "expo" && !/--web\b/.test(pkg.scripts[script]!) && script !== "web" ? ["--web", ...FRAMEWORK_FLAGS.expo] : FRAMEWORK_FLAGS[framework]
  const nodeModules = relative(dir, join(installRoot, "node_modules")) || "node_modules"
  const recipe: PreviewRecipe = {
    version: 1,
    label: FRAMEWORK_LABEL[framework],
    install: [{ command: installCommand(manager), ...(relCwd(root, installRoot) ? { cwd: relCwd(root, installRoot) } : {}) }],
    installUnless: nodeModules,
    command: scriptCommand(manager, script, flags),
    ...(relCwd(root, dir) ? { cwd: relCwd(root, dir) } : {}),
    env: NODE_ENV_NAMES,
  }
  return { recipe, label: `${FRAMEWORK_LABEL[framework]} (${manager})` }
}

type NodeFinding = { kind: "recipe"; recipe: PreviewRecipe; label: string } | { kind: "nothing"; reason: "library" | "cli" } | null

async function detectNode(root: string): Promise<NodeFinding> {
  const rootPkg = await readJson<PackageJson>(join(root, "package.json"))
  const candidates: string[] = [root]
  const names = await listDir(root)
  for (const parent of MONOREPO_PARENTS) {
    if (!names.includes(parent) || !(await isDirectory(join(root, parent)))) continue
    for (const child of (await listDir(join(root, parent))).sort()) candidates.push(join(root, parent, child))
  }
  for (const name of FRONTEND_DIRS) if (names.includes(name) && (await isDirectory(join(root, name)))) candidates.push(join(root, name))
  let found: { recipe: PreviewRecipe; label: string } | null = null
  for (const dir of candidates) {
    if (!(await exists(join(dir, "package.json")))) continue
    found = await nodeRecipeAt(root, dir)
    if (found) break
  }
  if (found) return { kind: "recipe", ...found }
  if (!rootPkg) return null
  if (rootPkg.bin !== undefined && !hasWebDependency(rootPkg)) return { kind: "nothing", reason: "cli" }
  if ((rootPkg.main !== undefined || rootPkg.module !== undefined || rootPkg.exports !== undefined || rootPkg.types !== undefined) && !hasWebDependency(rootPkg)) {
    return { kind: "nothing", reason: "library" }
  }
  return null
}

// ── Python ─────────────────────────────────────────────────────────────────

const PY_FILES = [
  "main.py", "app.py", "server.py", "api.py", "wsgi.py", "asgi.py", "streamlit_app.py", "Home.py", "gradio_app.py",
  "app/main.py", "app/app.py", "src/main.py", "src/app.py", "backend/main.py", "backend/app.py", "api/main.py", "src/app/main.py", "server/main.py",
]

function moduleOf(file: string): string {
  return file.replace(/\.py$/, "").split("/").join(".")
}

async function pythonRecipe(root: string, tools: PythonTools): Promise<{ recipe: PreviewRecipe; label: string } | null> {
  const names = await listDir(root)
  const requirements = names.includes("requirements.txt")
  const pyproject = names.includes("pyproject.toml")
  const venv = (await exists(join(root, ".venv", "bin", "python"))) ? ".venv" : (await exists(join(root, "venv", "bin", "python"))) ? "venv" : null
  const reqText = (await readText(join(root, "requirements.txt"))) ?? ""
  const pyText = (await readText(join(root, "pyproject.toml"))) ?? ""
  const deps = `${reqText}\n${pyText}`.toLowerCase()
  const wantsPackages = !venv && (requirements || pyproject)
  // Without uv or ensurepip nothing can be installed here: run on the system python and let the log say what is missing.
  const canInstall = tools.uv || tools.venv
  const python = venv ? `./${venv}/bin/python` : wantsPackages && canInstall ? "./.venv/bin/python" : "python3"
  const target = requirements ? ["-r", "requirements.txt"] : ["."]
  const install: PreviewRecipe["install"] =
    wantsPackages && canInstall
      ? tools.uv
        ? [{ command: ["uv", "venv", ".venv"] }, { command: ["uv", "pip", "install", "--python", "./.venv/bin/python", ...target] }]
        : [{ command: ["python3", "-m", "venv", ".venv"] }, { command: ["./.venv/bin/pip", "install", ...target] }]
      : undefined
  const base = (command: string[], label: string, env?: string[]) => ({
    recipe: { version: 1 as const, label, ...(install ? { install, installUnless: ".venv" } : {}), command, ...(env ? { env } : {}) },
    label,
  })

  if (names.includes("manage.py") && (deps.includes("django") || (await readText(join(root, "manage.py")))?.includes("django"))) {
    return base([python, "manage.py", "runserver", "{host}:{port}"], "Django")
  }
  for (const file of PY_FILES) {
    const text = await readText(join(root, file))
    if (text === null) continue
    const fastapi = /^(\w+)\s*=\s*FastAPI\(/m.exec(text)
    if (fastapi) return base([python, "-m", "uvicorn", `${moduleOf(file)}:${fastapi[1]}`, "--host", "{host}", "--port", "{port}"], "FastAPI")
    const flask = /^(\w+)\s*=\s*Flask\(/m.exec(text)
    if (flask) return base([python, "-m", "flask", "--app", `${moduleOf(file)}:${flask[1]}`, "run", "--host", "{host}", "--port", "{port}"], "Flask")
    if (/^\s*(import|from)\s+streamlit\b/m.test(text)) {
      return base([python, "-m", "streamlit", "run", file, "--server.port", "{port}", "--server.address", "{host}", "--server.headless", "true"], "Streamlit")
    }
    if (/^\s*(import|from)\s+gradio\b/m.test(text) && /\.launch\(/.test(text)) {
      return base([python, file], "Gradio", ["GRADIO_SERVER_PORT", "GRADIO_SERVER_NAME"])
    }
  }
  return null
}

// ── PHP, Ruby, static ──────────────────────────────────────────────────────

async function otherRecipe(root: string): Promise<{ recipe: PreviewRecipe; label: string } | null> {
  const names = await listDir(root)
  if (names.includes("artisan") && names.includes("composer.json")) {
    return {
      label: "Laravel",
      recipe: { version: 1, label: "Laravel", install: [{ command: ["composer", "install"] }], installUnless: "vendor", command: ["php", "artisan", "serve", "--host={host}", "--port={port}"] },
    }
  }
  if (names.includes("Gemfile") && (await exists(join(root, "bin", "rails")))) {
    return {
      label: "Rails",
      recipe: { version: 1, label: "Rails", install: [{ command: ["bundle", "install"] }], command: ["./bin/rails", "server", "-b", "{host}", "-p", "{port}"] },
    }
  }
  if (names.includes("index.php")) return { label: "PHP", recipe: { version: 1, label: "PHP", command: ["php", "-S", "{host}:{port}", "-t", "."] } }
  for (const dir of [".", "public", "dist", "build", "docs", "site", "www", "static"]) {
    if (await exists(join(root, dir, "index.html"))) {
      return {
        label: "HTML",
        recipe: { version: 1, label: "HTML", command: ["python3", "-m", "http.server", "{port}", "--bind", "{host}", "--directory", dir] },
      }
    }
  }
  return null
}

// ── launch.json ────────────────────────────────────────────────────────────

interface LaunchConfig {
  name?: string
  runtimeExecutable?: string
  runtimeArgs?: string[]
  port?: number
  cwd?: string
}

async function launchRecipe(root: string): Promise<{ recipe: PreviewRecipe; label: string } | null> {
  const file = await readJson<{ configurations?: LaunchConfig[] }>(join(root, ".claude", "launch.json"))
  const configs = (file?.configurations ?? []).filter((config) => typeof config?.runtimeExecutable === "string" && config.runtimeExecutable.trim())
  if (!configs.length) return null
  const preferred = configs.find((config) => /\b(web|app|dev|frontend|client|site|ui|preview)\b/i.test(config.name ?? "")) ?? configs[0]!
  const args = Array.isArray(preferred.runtimeArgs) ? preferred.runtimeArgs.filter((arg): arg is string => typeof arg === "string") : []
  const executable = preferred.runtimeExecutable!
  let command = [executable, ...args]
  const hasPlaceholder = command.some((arg) => arg.includes("{port}"))
  if (!hasPlaceholder && ["npm", "pnpm", "yarn", "bun"].includes(executable)) {
    // `npm run dev`: find what the script runs and add that framework's flags
    const script = args.find((arg, index) => !arg.startsWith("-") && (index === 0 ? arg !== "run" : args[index - 1] === "run" || args[index - 1] === "run-script"))
    const pkg = await readJson<PackageJson>(join(root, preferred.cwd ?? ".", "package.json"))
    const body = script ? (pkg?.scripts?.[script] ?? "") : ""
    const flags = pkg ? FRAMEWORK_FLAGS[frameworkOf(pkg, body)] : []
    if (flags.length) command = executable === "npm" && !args.includes("--") ? [...command, "--", ...flags] : [...command, ...flags]
  }
  const label = preferred.name?.slice(0, 60) || "launch.json"
  const needsInstall = ["npm", "pnpm", "yarn", "bun"].includes(executable)
  const manager = needsInstall ? await packageManagerFor(root, null) : null
  return {
    label,
    recipe: {
      version: 1,
      label,
      ...(manager ? { install: [{ command: installCommand(manager), ...(preferred.cwd && preferred.cwd !== "." ? { cwd: preferred.cwd } : {}) }], installUnless: "node_modules" } : {}),
      command,
      ...(preferred.cwd && preferred.cwd !== "." ? { cwd: preferred.cwd } : {}),
      env: NODE_ENV_NAMES,
    },
  }
}

async function composeWithPorts(root: string): Promise<boolean> {
  for (const name of ["docker-compose.yml", "docker-compose.yaml", "compose.yml", "compose.yaml"]) {
    const text = await readText(join(root, name))
    if (text !== null && /^\s*ports:\s*$/m.test(text)) return true
  }
  return false
}

/** What can install Python packages on this machine: uv, or python3 with ensurepip (the server image has neither by default). */
export interface PythonTools {
  uv: boolean
  venv: boolean
}

let probedTools: Promise<PythonTools> | null = null

async function onPath(name: string): Promise<boolean> {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (dir && (await exists(join(dir, name)))) return true
  }
  return false
}

export function probePythonTools(): Promise<PythonTools> {
  probedTools ??= (async () => {
    const venv = await new Promise<boolean>((resolve) => execFile("python3", ["-c", "import ensurepip, venv"], { timeout: 4000 }, (error) => resolve(!error)))
    return { uv: await onPath("uv"), venv }
  })()
  return probedTools
}

export function resetPythonToolsForTests(): void {
  probedTools = null
}

export interface DetectOptions {
  python?: PythonTools
}

export async function detectPreview(root: string, options: DetectOptions = {}): Promise<Detection> {
  let warning: string | undefined
  const saved = await loadRecipe(root)
  if (saved.status === "ok") return { kind: "recipe", source: "recipe", recipe: saved.validated.recipe, label: saved.validated.recipe.label ?? "recipe" }
  if (saved.status === "invalid") warning = saved.message

  const launch = await launchRecipe(root)
  if (launch) return { kind: "recipe", source: "launch", ...launch }

  const node = await detectNode(root)
  if (node?.kind === "recipe") return { kind: "recipe", source: "stack", recipe: node.recipe, label: node.label }
  const python = await pythonRecipe(root, options.python ?? (await probePythonTools()))
  if (python) return { kind: "recipe", source: "stack", ...python }
  const other = await otherRecipe(root)
  if (other) return { kind: "recipe", source: "stack", ...other }
  if (node?.kind === "nothing") return { kind: "nothing", reason: node.reason, warning }
  if (await composeWithPorts(root)) return { kind: "nothing", reason: "compose", warning }
  const entries = (await listDir(root)).filter((name) => !name.startsWith("."))
  if (entries.length === 0) return { kind: "nothing", reason: "empty", warning }
  if (entries.includes("pyproject.toml") || entries.includes("setup.py") || entries.includes("Cargo.toml") || entries.includes("go.mod")) {
    // A package or a program we have no way to serve: a library until an AI looks at it and says otherwise.
    return { kind: "nothing", reason: entries.includes("pyproject.toml") || entries.includes("setup.py") ? "library" : "unknown", warning }
  }
  return { kind: "nothing", reason: "unknown", warning }
}
