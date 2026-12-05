/**
 * The preview recipe: how to start a project's dev server, as data. It is read
 * from `.gora/preview.json` (written by the owner, by the AI helper through the
 * preview tool, or by a first successful start) and checked by the same rules
 * wherever it comes from: a detector's guess, a launch.json entry, an agent's
 * tool call.
 *
 * The rules, because the command comes from files an agent may have written:
 *  - argv, never a shell string: nothing is interpreted, `;`, `&&`, `$(...)` are
 *    just characters. Shells, `env`, `sudo` and friends are refused;
 *  - the executable is a known dev tool (npm, pnpm, vite, uvicorn, ...) or a file
 *    inside the project, with the sub-commands and modules that start a server
 *    (no `node -e`, `python -c`, `npm publish`), no package manager options, no
 *    package or URL sources, no path argument outside the project (also through a
 *    link), and a stated bind host for the tools that listen on every interface;
 *  - this is a filter against mistakes and against an agent steered by a README,
 *    NOT a sandbox: the project's own scripts, config and dependencies run as
 *    the server's user. What allows that is the per-project confirmation
 *    (runner.ts, trust), not these rules;
 *  - the working directory exists and stays inside the project (real path);
 *  - the port is only ever from the runner's range and is filled in by the
 *    runner (`{port}` in an argument, or an env name that holds the port);
 *  - env lists names only; their values are the allocated port and host.
 */
import { mkdir, realpath, rename, writeFile } from "node:fs/promises"
import { basename, dirname, isAbsolute, join, normalize, relative, resolve } from "node:path"
import { z } from "zod"
import {
  PREVIEW_RECIPE_PATH,
  PREVIEW_RUNNER_BIND_HOST,
  PREVIEW_RUNNER_PORT_MAX,
  PREVIEW_RUNNER_PORT_MIN,
} from "../../../shared/preview-runner"
import { goraDirState, readPlain, UnsafeGoraPathError, writeFresh } from "./safe-fs"

export interface RecipeStep {
  command: string[]
  /** Relative to the project folder; default: the project folder. */
  cwd?: string
}

export interface PreviewRecipe {
  version: 1
  /** What it is, for the progress text («Vite», «FastAPI»). */
  label?: string
  /** Steps run before the start, one after another. */
  install?: RecipeStep[]
  /** Skip the install when this path (relative to the start's cwd) exists: `node_modules`, `.venv`. */
  installUnless?: string
  command: string[]
  cwd?: string
  /** The port used last time; tried first when it is in the runner's range and free. */
  port?: number
  /** Names of env variables the runner fills in: the port ones with the port, the host ones with the bind host. */
  env?: string[]
  /** Path the readiness check requests (default `/`). */
  readyPath?: string
}

export class PreviewRecipeError extends Error {
  constructor(
    readonly code: "schema" | "command" | "cwd" | "port" | "env",
    message: string,
  ) {
    super(message)
    this.name = "PreviewRecipeError"
  }
}

const argSchema = z.string().max(2000)
const stepSchema = z.object({ command: z.array(argSchema).min(1).max(40), cwd: z.string().max(500).optional() }).strict()

export const previewRecipeSchema = z
  .object({
    version: z.literal(1).default(1),
    label: z.string().max(80).optional(),
    install: z.union([stepSchema, z.array(stepSchema).max(6)]).optional(),
    installUnless: z.string().max(300).optional(),
    command: z.array(argSchema).min(1).max(40),
    cwd: z.string().max(500).optional(),
    port: z.number().int().optional(),
    env: z.array(z.string().max(64)).max(12).optional(),
    readyPath: z.string().max(300).optional(),
  })
  .strict()

/** Env names whose value is the allocated port / the bind host. Nothing else can be set by a recipe. */
export const PORT_ENV_NAMES: ReadonlySet<string> = new Set(["PORT", "VITE_PORT", "DEV_PORT", "APP_PORT", "SERVER_PORT", "GRADIO_SERVER_PORT", "STREAMLIT_SERVER_PORT"])
export const HOST_ENV_NAMES: ReadonlySet<string> = new Set(["HOST", "HOSTNAME", "APP_HOST", "BIND_ADDR", "GRADIO_SERVER_NAME", "STREAMLIT_SERVER_ADDRESS"])

/** What every preview process gets besides the recipe's names: no browser, no telemetry, unbuffered output. */
export const PREVIEW_BASE_ENV: Readonly<Record<string, string>> = {
  BROWSER: "none",
  NO_COLOR: "1",
  FORCE_COLOR: "0",
  NEXT_TELEMETRY_DISABLED: "1",
  ASTRO_TELEMETRY_DISABLED: "1",
  NUXT_TELEMETRY_DISABLED: "1",
  DO_NOT_TRACK: "1",
  PYTHONUNBUFFERED: "1",
  STREAMLIT_BROWSER_GATHER_USAGE_STATS: "false",
  STREAMLIT_SERVER_HEADLESS: "true",
  GRADIO_ANALYTICS_ENABLED: "False",
}

const SHELL_LIKE = new Set([
  "sh", "bash", "zsh", "dash", "fish", "csh", "tcsh", "ksh", "ash", "busybox", "env", "sudo", "su", "doas", "xargs",
  "nohup", "setsid", "timeout", "time", "exec", "eval", "nice", "ionice", "script", "screen", "tmux", "ssh", "scp",
  "curl", "wget", "nc", "ncat", "socat", "rm", "dd", "chmod", "chown", "kill", "pkill", "docker", "podman", "perl", "osascript",
])

const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"])
const PM_RUN = new Set(["run", "run-script", "start", "dev", "serve", "preview", "exec", "dlx"])
const PM_INSTALL = new Set(["install", "i", "ci"])
/** yarn and bun also run a script by its bare name: these sub-commands are never one of those. */
const PM_NEVER = new Set([
  "publish", "login", "logout", "config", "set", "link", "unlink", "global", "cache", "pack", "init", "create", "add", "remove", "rm",
  "update", "upgrade", "patch", "unplug", "npm", "plugin", "x", "whoami", "version", "owner", "access", "deprecate", "unpublish", "token",
])
const NPX_PACKAGES = new Set([
  "vite", "next", "nuxt", "nuxi", "astro", "remix", "expo", "serve", "http-server", "live-server", "parcel", "webpack", "webpack-dev-server",
  "storybook", "docusaurus", "gatsby", "ng", "svelte-kit", "react-scripts", "tsx", "ts-node", "nodemon",
  "wrangler", "vitepress", "eleventy", "11ty", "turbo", "nx", "rsbuild", "rspack", "umi", "vue-cli-service", "quasar", "ionic",
])
const BARE_TOOLS = new Set([
  "vite", "next", "nuxt", "nuxi", "astro", "remix", "expo", "react-scripts", "http-server", "serve", "live-server", "parcel", "storybook",
  "ng", "gatsby", "docusaurus", "vitepress", "vue-cli-service", "svelte-kit", "uvicorn", "gunicorn", "hypercorn", "daphne", "flask",
  "streamlit", "gradio", "django-admin", "mkdocs", "jekyll", "hugo", "rails",
])
const PY_RUN_MODULES = new Set(["uvicorn", "flask", "streamlit", "gradio", "http.server", "gunicorn", "hypercorn", "daphne", "sanic", "waitress", "fastapi", "mkdocs", "django", "chainlit", "panel", "nicegui", "reflex", "textual"])
const PY_INSTALL_MODULES = new Set(["pip", "venv"])
const NODE_BANNED_FLAGS = new Set(["-e", "--eval", "-p", "--print", "-r", "--require", "--import", "--input-type", "-i", "--interactive", "--loader", "--experimental-loader"])

/** Tools that run something else, or evaluate code, when given the wrong flag: a project file only. */
const SCRIPT_RUNNERS = new Set(["tsx", "ts-node", "nodemon"])
const SCRIPT_RUNNER_BANNED = new Set(["-e", "--eval", "-p", "--print", "--exec", "-x", "-r", "--require", "--import", "--loader", "--experimental-loader", "--input-type"])
/** The sub-commands of a tool that start a server; every other one (deploy, runner, console, add) is refused. */
const TOOL_SUBCOMMANDS: Record<string, ReadonlySet<string>> = {
  rails: new Set(["server", "s"]),
  mkdocs: new Set(["serve"]),
  "django-admin": new Set(["runserver"]),
  django: new Set(["runserver"]),
  jekyll: new Set(["serve", "s", "server"]),
  hugo: new Set(["server", "serve"]),
  ng: new Set(["serve", "s"]),
  expo: new Set(["start"]),
  nuxi: new Set(["dev", "preview"]),
  nuxt: new Set(["dev", "start", "preview"]),
  astro: new Set(["dev", "preview", "start"]),
  next: new Set(["dev", "start"]),
  gatsby: new Set(["develop", "serve"]),
  docusaurus: new Set(["start", "serve"]),
  vitepress: new Set(["dev", "serve", "preview"]),
  "svelte-kit": new Set(["dev", "preview"]),
  remix: new Set(["dev", "vite:dev"]),
  storybook: new Set(["dev"]),
  wrangler: new Set(["dev"]),
  streamlit: new Set(["run"]),
  fastapi: new Set(["dev", "run"]),
  chainlit: new Set(["run"]),
  panel: new Set(["serve"]),
  reflex: new Set(["run"]),
  turbo: new Set(["run", "dev"]),
  nx: new Set(["run", "serve", "dev", "start", "run-many"]),
}
/** Tools that listen on every interface unless told otherwise: the command has to say where (`{host}` or an env name). */
const HOST_REQUIRED = new Set(["serve", "http-server", "live-server", "streamlit"])
const BUNDLE_TOOLS = new Set(["rails", "puma", "rackup", "jekyll", "unicorn", "thin", "middleman", "hanami"])
const LOOPBACK_HOSTS = new Set(["{host}", "127.0.0.1", "localhost", "::1", "[::1]"])
/** Package manager options that move the work elsewhere (another folder, workspace, registry, shell). */
const PM_BANNED_FLAGS = new Set([
  "--prefix", "--cwd", "--dir", "-C", "--workspace", "--workspaces", "--filter", "-F", "--userconfig", "--globalconfig", "--registry", "--script-shell", "--use-yarnrc", "--yarn-path",
])
const INSTALL_FLAGS_OK = new Set([
  "--frozen-lockfile", "--immutable", "--legacy-peer-deps", "--no-audit", "--no-fund", "--prefer-offline", "--ignore-scripts", "--silent", "--force", "--no-progress", "--ci", "--offline",
])
const PIP_VALUE_FLAGS = new Set(["-r", "--requirement", "-c", "--constraint", "--python", "-e", "--editable"])
/** A URL or package source in an argument: npm:, jsr:, https:, git+..., github: ... */
const SOURCE_SPEC = /^(?:npm|jsr|https?|file|data|git\+[a-z]+|github|gitlab|bitbucket|git|ssh|link|portal|patch|workspace):/i
const WILDCARD_HOST = /^(?:0\.0\.0\.0|::|\[::\])(?::(?:\d+|\{port\}))?$/

const SAFE_TOKEN = /^[^\0\r\n]*$/

export function isInside(root: string, path: string): boolean {
  const rel = relative(root, path)
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))
}

/** `python`, `python3`, `python3.12` -> `python`; `pip3` -> `pip`; the base name of a path. */
function toolName(executable: string): string {
  const name = basename(executable)
  if (/^python[\d.]*$/.test(name)) return "python"
  if (/^pip[\d.]*$/.test(name)) return "pip"
  return name
}

/** A relative path argument that must stay inside the project (checked on the text; the file may not exist yet). */
function insideProject(root: string, cwd: string, value: string): boolean {
  if (value.includes("\0")) return false
  const target = isAbsolute(value) ? normalize(value) : resolve(cwd, value)
  return isInside(root, target)
}

/** The parts of an argument that can name a path: the word, the value of `--flag=value`, the value glued to `-d/etc`. */
function argValues(arg: string): string[] {
  const out: string[] = []
  if (!arg.startsWith("-")) out.push(arg)
  const eq = arg.indexOf("=")
  if (eq >= 0) out.push(arg.slice(eq + 1))
  if (/^-[A-Za-z][^-=]/.test(arg)) out.push(arg.slice(2))
  return out
}

function isPathLike(value: string): boolean {
  return value.startsWith("/") || value.startsWith("~") || /^[A-Za-z]:[\\/]/.test(value) || value.split(/[\\/]/).includes("..")
}

/** Every argument: no package or URL source, no wildcard bind address, no path outside the project (the text of it; links are checked on the file system). */
function guardArguments(args: string[], root: string, cwd: string): void {
  for (const arg of args) {
    for (const value of argValues(arg)) {
      if (!value) continue
      if (SOURCE_SPEC.test(value)) fail("packages and URLs are not started or installed from the command line")
      if (WILDCARD_HOST.test(value)) fail("listening on every interface is not allowed: use {host}")
      // `~` means the home folder to the tools that expand it; here it would read as a folder named `~` inside the project.
      if (isPathLike(value) && (value.startsWith("~") || !insideProject(root, cwd, value))) fail("an argument points outside the project")
    }
  }
}

/** The real path of the deepest part of `path` that exists, with the rest (not there yet) appended; null when nothing resolves. */
async function realpathOfExisting(path: string): Promise<string | null> {
  let current = path
  const rest: string[] = []
  for (;;) {
    try {
      return join(await realpath(current), ...rest.reverse())
    } catch {
      const parent = dirname(current)
      if (parent === current) return null
      rest.push(basename(current))
      current = parent
    }
  }
}

/** Existing paths among the arguments (and the executable) must still be inside the project once links are followed. */
export async function guardLinks(argv: readonly string[], root: string, cwd: string): Promise<void> {
  const realRoot = await realpath(root).catch(() => root)
  for (const token of argv) {
    for (const value of argValues(token)) {
      if (!value || value.startsWith("{") || value.length > 500) continue
      const real = await realpathOfExisting(resolve(cwd, value))
      if (real !== null && !isInside(realRoot, real)) fail("an argument points outside the project through a link")
    }
  }
}

function mentionsHost(args: readonly string[], hostEnv: boolean): boolean {
  return hostEnv || args.some((arg) => /\{host\}|127\.0\.0\.1|localhost|::1/.test(arg))
}

function checkHttpServer(args: readonly string[]): void {
  let bind: string | undefined
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!
    if (arg === "--bind" || arg === "-b") bind = args[index + 1]
    else if (arg.startsWith("--bind=")) bind = arg.slice("--bind=".length)
  }
  if (!bind || !LOOPBACK_HOSTS.has(bind)) fail("python -m http.server must be started with --bind {host}")
}

/** What a tool may be asked to do once it is known: only the sub-commands that start a server, and only where it listens. */
function checkToolArgs(tool: string, args: readonly string[], hostEnv: boolean, root: string, cwd: string): void {
  const subs = TOOL_SUBCOMMANDS[tool]
  if (subs) {
    const first = firstNonFlag([...args])
    if (!first || !subs.has(first.value)) fail(`${tool}: only ${[...subs].join(", ")} start a server`)
  }
  if (tool === "flask") {
    const runAt = args.indexOf("run")
    if (runAt < 0) fail("flask: only run starts a server")
    for (let index = 0; index < runAt; index += 1) {
      const arg = args[index]!
      if (arg === "--app" || arg === "-A") index += 1
      else if (!arg.startsWith("--app=") && arg !== "--debug" && arg !== "--no-debug") fail("flask: unexpected option before run")
    }
  }
  if (SCRIPT_RUNNERS.has(tool)) {
    for (const arg of args) if (SCRIPT_RUNNER_BANNED.has(arg.split("=")[0]!)) fail(`${tool} ${arg} runs code or another command`)
    const script = firstNonFlag([...args])
    if (!script || !insideProject(root, cwd, script.value)) fail(`${tool} runs a script of the project`)
  }
  if (HOST_REQUIRED.has(tool) && !mentionsHost(args, hostEnv)) fail(`${tool} must be told to listen on {host}`)
}

function firstNonFlag(args: string[]): { index: number; value: string } | null {
  for (let index = 0; index < args.length; index += 1) {
    if (!args[index]!.startsWith("-")) return { index, value: args[index]! }
  }
  return null
}

function fail(message: string): never {
  throw new PreviewRecipeError("command", message)
}

/**
 * Check one argv (the start or an install step). `cwd` is the absolute working directory,
 * `root` the project folder. Throws PreviewRecipeError("command").
 */
export function validateCommand(argv: string[], root: string, cwd: string, kind: "run" | "install", hostEnv = false): void {
  if (!Array.isArray(argv) || argv.length === 0) fail("empty command")
  if (argv.length > 40) fail("too many arguments")
  for (const arg of argv) {
    if (typeof arg !== "string" || arg.length > 2000 || !SAFE_TOKEN.test(arg)) fail("an argument has a control character or is too long")
  }
  const [executable, ...args] = argv as [string, ...string[]]
  if (!executable.trim()) fail("empty executable")
  const pathLike = executable.includes("/")
  // A name or a plain relative path: no spaces or shell syntax in it (it is never a command line).
  if (!/^[A-Za-z0-9_@+.\-/]+$/.test(executable)) fail("the executable must be a program name or a path, not a command line")
  if (pathLike) {
    if (!insideProject(root, cwd, executable)) fail("the executable is outside the project")
    if (SHELL_LIKE.has(basename(executable))) fail("shells and wrappers are not started")
  } else if (SHELL_LIKE.has(executable)) {
    fail("shells and wrappers are not started")
  }
  guardArguments(args, root, cwd)
  const name = toolName(executable)
  if (PACKAGE_MANAGERS.has(name)) {
    if (args[0]?.startsWith("-")) fail("package manager options before the sub-command are not allowed")
    const sub = firstNonFlag(args)
    if (!sub) fail("a package manager needs a sub-command")
    const word = sub.value
    const rest = args.slice(sub.index + 1)
    const separator = rest.indexOf("--")
    // npm reads every option before `--`; the others hand what follows the script's name to the script, but not their own options.
    if (kind === "run") {
      for (const arg of name === "npm" ? (separator < 0 ? rest : rest.slice(0, separator)) : rest) {
        if (arg.startsWith("-") && (name === "npm" || PM_BANNED_FLAGS.has(arg.split("=")[0]!))) fail(`${name} option ${arg.split("=")[0]} is not allowed (pass options to the script after --)`)
      }
    }
    if (name !== "npm" && (word === "run" || word === "run-script" || word === "exec" || word === "dlx") && rest[0]?.startsWith("-")) fail(`${name} options before the script are not allowed`)
    if (kind === "install") {
      if (!PM_INSTALL.has(word)) fail("only install is allowed as an install step")
      // Everything from the project's own manifest and lockfile; no package named on the command line.
      for (const arg of rest) if (!INSTALL_FLAGS_OK.has(arg)) fail("an install step installs the project's own dependencies: no packages or other options")
    } else if (name === "npm" || name === "pnpm") {
      if (!PM_RUN.has(word)) fail(`${name} ${word} does not start a server`)
    } else if (PM_NEVER.has(word) || PM_INSTALL.has(word)) {
      fail(`${name} ${word} does not start a server`)
    }
    if ((word === "exec" || word === "dlx") && kind === "run") checkNpxLike(rest, hostEnv, root, cwd)
    return
  }
  if (name === "npx" || name === "bunx") {
    if (kind === "install") fail("not an install step")
    checkNpxLike(args, hostEnv, root, cwd)
    return
  }
  if (name === "python") {
    const first = args[0]
    if (first === "-m") {
      const module = args[1] ?? ""
      const allowed = kind === "install" ? PY_INSTALL_MODULES : PY_RUN_MODULES
      if (!allowed.has(module)) fail(`python -m ${module} is not allowed here`)
      if (module === "pip" && args[2] !== "install") fail("only pip install is allowed")
      if (module === "pip") checkPipInstall(args.slice(3))
      if (module === "venv" && !(args[2] && insideProject(root, cwd, args[2]))) fail("the virtual environment must be inside the project")
      if (kind === "run") {
        if (module === "http.server") checkHttpServer(args.slice(2))
        checkToolArgs(module, args.slice(2), hostEnv, root, cwd)
      }
      return
    }
    if (kind === "install") fail("not an install step")
    if (first && !first.startsWith("-") && /\.py$/.test(first) && insideProject(root, cwd, first)) return
    fail("python runs a module (-m) or a script of the project")
  }
  if (name === "pip") {
    if (args[0] !== "install") fail("only pip install is allowed")
    checkPipInstall(args.slice(1))
    return
  }
  if (name === "uv") {
    if (!["sync", "pip", "run", "venv"].includes(args[0] ?? "")) fail("uv: only sync, venv, pip and run are allowed")
    if (args[0] === "run" && kind === "install") fail("not an install step")
    if (args[0] === "venv" && !(args[1] && insideProject(root, cwd, args[1]))) fail("the virtual environment must be inside the project")
    if (args[0] === "run") {
      const rest = args.slice(1)
      const tool = firstNonFlag(rest)
      if (!tool || !(PY_RUN_MODULES.has(tool.value) || BARE_TOOLS.has(tool.value) || /\.py$/.test(tool.value))) fail("uv run: not a known server tool")
      // `uv run --with <package>` installs and runs what it is told: only the options that change nothing.
      for (const option of rest.slice(0, tool.index)) if (!["--frozen", "--locked", "--no-sync", "--offline"].includes(option)) fail("uv run: option not allowed")
      if (/\.py$/.test(tool.value)) {
        if (!insideProject(root, cwd, tool.value)) fail("uv run: the script must be inside the project")
      } else {
        checkToolArgs(tool.value, rest.slice(tool.index + 1), hostEnv, root, cwd)
      }
    }
    if (args[0] === "pip" && args[1] !== "install") fail("only uv pip install is allowed")
    if (args[0] === "pip") checkPipInstall(args.slice(2))
    return
  }
  if (name === "node" || name === "deno") {
    if (kind === "install") fail("not an install step")
    if (name === "deno") {
      if (!["task", "run"].includes(args[0] ?? "")) fail("deno: only task and run are allowed")
      if (args[0] === "run") {
        const script = firstNonFlag(args.slice(1))
        if (!script || !insideProject(root, cwd, script.value)) fail("deno runs a script of the project")
      }
      return
    }
    for (const arg of args) {
      if (!arg.startsWith("-")) break
      const flag = arg.split("=")[0]!
      if (NODE_BANNED_FLAGS.has(flag)) fail(`${flag} runs code from the command line`)
    }
    const script = firstNonFlag(args)
    if (!script || !insideProject(root, cwd, script.value)) fail("node runs a script of the project")
    return
  }
  if (name === "php") {
    if (kind === "install") fail("not an install step")
    for (const flag of ["-r", "-R", "-B", "-E", "-F"]) if (args.includes(flag)) fail(`php ${flag} runs code from the command line`)
    const serve = args.indexOf("-S")
    if (serve >= 0) {
      const address = args[serve + 1] ?? ""
      const host = address.slice(0, address.lastIndexOf(":"))
      if (!LOOPBACK_HOSTS.has(host)) fail("php -S must listen on {host}")
    }
    return
  }
  if (name === "ruby") {
    if (kind === "install") fail("not an install step")
    const script = firstNonFlag(args)
    if (args.some((arg) => arg === "-e") || !script || !insideProject(root, cwd, script.value)) fail("ruby runs a script of the project")
    return
  }
  if (name === "bundle") {
    const sub = args[0]
    if (kind === "install" ? sub !== "install" : !["exec", "install"].includes(sub ?? "")) fail("bundle: only install and exec are allowed")
    if (sub === "exec") {
      const tool = args[1] ?? ""
      if (!BUNDLE_TOOLS.has(tool)) fail(`bundle exec ${tool} is not a known server`)
      checkToolArgs(tool, args.slice(2), hostEnv, root, cwd)
    }
    return
  }
  if (name === "composer") {
    if (args[0] !== "install" || kind !== "install") fail("composer: only install is allowed")
    return
  }
  if (name === "go") {
    if (args[0] !== "run" && !(kind === "install" && args[0] === "mod" && args[1] === "download")) fail("go: only run (and mod download) are allowed")
    if (args[0] === "run") {
      const target = firstNonFlag(args.slice(1))
      // A package of this module (`.`, `./cmd/server`, `main.go`), never `host/module@version`.
      if (!target || target.value.includes("@") || !/^(?:\.{1,3}|\.\/.*|[\w-]+\.go|[\w-]+(?:\/[\w-]+)*)$/.test(target.value)) fail("go run: only a package or file of the project")
    }
    return
  }
  if (name === "cargo") {
    if (args[0] !== "run" && args[0] !== "watch") fail("cargo: only run is allowed")
    return
  }
  if (name === "dotnet") {
    if (!["run", "watch"].includes(args[0] ?? "")) fail("dotnet: only run and watch are allowed")
    return
  }
  if (BARE_TOOLS.has(name) && kind === "run") {
    checkToolArgs(name, args, hostEnv, root, cwd)
    return
  }
  if (pathLike && kind === "run") return // a script or binary of the project itself
  fail(`${basename(executable)} is not a known dev tool`)
}

function checkNpxLike(args: string[], hostEnv: boolean, root: string, cwd: string): void {
  const first = args[0]
  if (first === undefined) fail("no package given")
  // No options at all: --package=<anything>, -p, --call, --yes would run a package that is not the named tool.
  if (first.startsWith("-")) fail("npx options are not allowed: the tool's name comes first")
  // A version or tag may follow the name (vite@5); an alias or source (vite@npm:other, @file:...) may not.
  const tool = first.replace(/@[0-9A-Za-z.^~*-]+$/, "")
  if (!NPX_PACKAGES.has(tool)) fail(`${first} is not a known dev tool`)
  checkToolArgs(tool, args.slice(1), hostEnv, root, cwd)
}

/** `pip install` / `uv pip install`: the project's own files (`-r requirements.txt`, `.`, `-e .`); no package named, no index or URL. */
function checkPipInstall(args: readonly string[]): void {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!
    if (arg.startsWith("-")) {
      if (PIP_VALUE_FLAGS.has(arg)) index += 1
      continue
    }
    if (arg !== ".") fail("pip installs from the project's own files (-r requirements.txt or .), not by package name")
  }
}

/** Resolve a recipe's working directory to a real path inside the project; throws PreviewRecipeError("cwd"). */
export async function resolveCwd(root: string, cwd: string | undefined): Promise<string> {
  const realRoot = await realpath(root).catch(() => root)
  const wanted = cwd && cwd !== "." ? cwd : "."
  if (isAbsolute(wanted) || wanted.includes("\0")) throw new PreviewRecipeError("cwd", "the working directory must be a folder inside the project")
  let real: string
  try {
    real = await realpath(resolve(realRoot, wanted))
  } catch {
    throw new PreviewRecipeError("cwd", "the working directory does not exist")
  }
  if (!isInside(realRoot, real)) throw new PreviewRecipeError("cwd", "the working directory is outside the project")
  return real
}

export function validateEnvNames(names: readonly string[] | undefined): string[] {
  const out: string[] = []
  for (const name of names ?? []) {
    if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(name)) throw new PreviewRecipeError("env", `env name ${JSON.stringify(name).slice(0, 40)} is not valid`)
    if (!PORT_ENV_NAMES.has(name) && !HOST_ENV_NAMES.has(name)) throw new PreviewRecipeError("env", `${name} cannot be set by a recipe (names only: the runner fills the port and the host)`)
    if (!out.includes(name)) out.push(name)
  }
  return out
}

export function isRunnerPort(port: unknown): port is number {
  return typeof port === "number" && Number.isInteger(port) && port >= PREVIEW_RUNNER_PORT_MIN && port <= PREVIEW_RUNNER_PORT_MAX
}

async function guardLinksAsRecipe(argv: readonly string[], root: string, cwd: string): Promise<void> {
  await guardLinks(argv, root, cwd)
}

export interface ValidatedRecipe {
  recipe: PreviewRecipe
  /** Absolute, real working directory of the start. */
  cwd: string
  /** Absolute, real working directories of the install steps. */
  installCwds: string[]
}

/** Parse and check a recipe (from JSON, a detector or the tool). Throws PreviewRecipeError. */
export async function validateRecipe(raw: unknown, root: string): Promise<ValidatedRecipe> {
  const parsed = previewRecipeSchema.safeParse(raw)
  if (!parsed.success) throw new PreviewRecipeError("schema", parsed.error.issues[0]?.message ?? "invalid recipe")
  const data = parsed.data
  const install = data.install === undefined ? [] : Array.isArray(data.install) ? data.install : [data.install]
  if (data.port !== undefined && !isRunnerPort(data.port)) {
    throw new PreviewRecipeError("port", `the port must be ${PREVIEW_RUNNER_PORT_MIN}-${PREVIEW_RUNNER_PORT_MAX} (the runner picks it)`)
  }
  const env = validateEnvNames(data.env)
  const hostEnv = env.some((name) => HOST_ENV_NAMES.has(name))
  const cwd = await resolveCwd(root, data.cwd)
  const installCwds: string[] = []
  for (const step of install) {
    const stepCwd = await resolveCwd(root, step.cwd ?? data.cwd)
    validateCommand(step.command, await realpath(root).catch(() => root), stepCwd, "install", hostEnv)
    await guardLinksAsRecipe(step.command, root, stepCwd)
    installCwds.push(stepCwd)
  }
  validateCommand(data.command, await realpath(root).catch(() => root), cwd, "run", hostEnv)
  await guardLinksAsRecipe(data.command, root, cwd)
  if (data.installUnless !== undefined && !insideProject(root, cwd, data.installUnless)) {
    throw new PreviewRecipeError("cwd", "installUnless must stay inside the project")
  }
  if (data.readyPath !== undefined && !data.readyPath.startsWith("/")) throw new PreviewRecipeError("command", "readyPath starts with /")
  const recipe: PreviewRecipe = {
    version: 1,
    ...(data.label ? { label: data.label } : {}),
    ...(install.length ? { install: install.map((step) => ({ command: step.command, ...(step.cwd ? { cwd: step.cwd } : {}) })) } : {}),
    ...(data.installUnless ? { installUnless: data.installUnless } : {}),
    command: data.command,
    ...(data.cwd && data.cwd !== "." ? { cwd: data.cwd } : {}),
    ...(data.port !== undefined ? { port: data.port } : {}),
    ...(env.length ? { env } : {}),
    ...(data.readyPath ? { readyPath: data.readyPath } : {}),
  }
  return { recipe, cwd, installCwds }
}

/** Fill `{port}` and `{host}` in an argument list. */
export function expandArgv(argv: readonly string[], values: { port: number; host?: string }): string[] {
  const host = values.host ?? PREVIEW_RUNNER_BIND_HOST
  return argv.map((arg) => arg.split("{port}").join(String(values.port)).split("{host}").join(host))
}

/** The env of one process: the base set, the recipe's names filled in. */
export function recipeEnv(names: readonly string[] | undefined, values: { port: number; host?: string }): Record<string, string> {
  const host = values.host ?? PREVIEW_RUNNER_BIND_HOST
  const env: Record<string, string> = { ...PREVIEW_BASE_ENV }
  for (const name of names ?? []) {
    if (PORT_ENV_NAMES.has(name)) env[name] = String(values.port)
    else if (HOST_ENV_NAMES.has(name)) env[name] = host
  }
  return env
}

/** The command as one line for the progress text and the log header (display only, never executed). */
export function displayCommand(argv: readonly string[]): string {
  return argv.map((arg) => (/^[\w@%+=:,./{}-]+$/.test(arg) ? arg : JSON.stringify(arg))).join(" ").slice(0, 300)
}

export type LoadedRecipe = { status: "none" } | { status: "invalid"; message: string } | { status: "ok"; validated: ValidatedRecipe }

export async function loadRecipe(root: string): Promise<LoadedRecipe> {
  let text: string | null
  try {
    if ((await goraDirState(root)) === "absent") return { status: "none" }
    text = await readPlain(join(root, PREVIEW_RECIPE_PATH))
  } catch (error) {
    // A link instead of the folder or the file: never followed, and nothing of where it points is shown.
    if (error instanceof UnsafeGoraPathError) return { status: "invalid", message: "the preview recipe of the project is a link" }
    return { status: "none" }
  }
  if (text === null) return { status: "none" }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    // JSON's own message quotes the file; say only that it is not JSON.
    return { status: "invalid", message: "preview.json is not valid JSON" }
  }
  try {
    return { status: "ok", validated: await validateRecipe(json, root) }
  } catch (error) {
    return { status: "invalid", message: error instanceof Error ? error.message : String(error) }
  }
}

/** The project's `.gora` folder (a plain folder, never a link), with a `.gitignore` that keeps the log and the state file out of git. */
export async function ensureGoraDir(root: string): Promise<string> {
  const dir = join(root, dirname(PREVIEW_RECIPE_PATH))
  await goraDirState(root)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, ".gitignore"), "*.log\npreview-state.json\n", { flag: "wx" }).catch(() => {})
  return dir
}

/** Write `.gora/preview.json` (atomically, replacing a link rather than writing through it). */
export async function saveRecipe(root: string, recipe: PreviewRecipe): Promise<void> {
  await ensureGoraDir(root)
  const target = join(root, PREVIEW_RECIPE_PATH)
  const temporary = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
  writeFresh(temporary, `${JSON.stringify(recipe, null, 2)}\n`)
  await rename(temporary, target)
}
