/** A draft `.gora/checks.yaml` from what the project already has (package scripts, pytest, playwright, compose, make). Never written by itself. */
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"

export interface Suggestion { yaml: string; detected: string[] }

export function suggestChecks(root: string): Suggestion {
  const detected: string[] = []
  const checks: string[] = []
  const add = (id: string, command: string, extra: string[] = []) => {
    checks.push([`  - id: ${id}`, `    command: ${command}`, ...extra.map((l) => `    ${l}`)].join("\n"))
  }
  const read = (name: string) => { try { return readFileSync(join(root, name), "utf8") } catch { return null } }
  const pkgText = read("package.json")
  const hasLock = existsSync(join(root, "pnpm-lock.yaml")) ? "pnpm" : existsSync(join(root, "yarn.lock")) ? "yarn" : "npm"
  const run = (script: string) => (hasLock === "npm" ? `npm run ${script}` : `${hasLock} run ${script}`)
  // Every file of the repository (minus what git does not track): narrower lists miss `components/`, `pages/`, `prisma/`, configs and
  // `.env` files in real layouts and serve stale passes. Narrow it by hand once you know what feeds the check.
  const srcGlobs = "inputs: [\"**\"]   # narrow it only when you are sure what the check reads"
  if (pkgText) {
    try {
      const scripts = ((JSON.parse(pkgText) as { scripts?: Record<string, string> }).scripts ?? {})
      detected.push(`package.json scripts: ${Object.keys(scripts).slice(0, 12).join(", ")}`)
      for (const name of ["typecheck", "type-check", "tsc", "lint", "test", "test:unit", "build"]) {
        if (!scripts[name]) continue
        add(name.replace(":", "-"), run(name), [srcGlobs, `env: [NODE_ENV]`, ...(name === "build" ? ["heavy: { mem: 4g }", "timeout: 900"] : [])])
      }
      for (const name of Object.keys(scripts).filter((n) => /e2e|playwright/.test(n)).slice(0, 2)) add(name.replace(":", "-"), run(name), ["inputs: [\"**\"]", "heavy: { mem: 6g }", "timeout: 1800", "noCache: false  # set true if it deploys or migrates"])
    } catch { /* unreadable package.json */ }
  }
  const pw = readdirSync(root).find((f) => /^playwright\.config\./.test(f))
  if (pw && !checks.some((c) => /playwright/.test(c))) { detected.push(pw); add("e2e", "npx playwright test", ["inputs: [\"**\"]", "heavy: { mem: 6g }"]) }
  const pyproject = read("pyproject.toml")
  if (existsSync(join(root, "pytest.ini")) || (pyproject && /\[tool\.pytest/.test(pyproject)) || existsSync(join(root, "tests"))) {
    if (pyproject || existsSync(join(root, "pytest.ini"))) {
      detected.push("pytest")
      add("pytest", "python3 -m pytest -q", ["inputs: [\"**\"]", "deps: auto", "scope: tests", "covers: [\"tests/**/test_*.py\"]"])
    }
  }
  const compose = ["docker-compose.yml", "docker-compose.yaml", "compose.yml", "compose.yaml"].find((f) => existsSync(join(root, f)))
  if (compose) {
    detected.push(compose)
    const text = read(compose) ?? ""
    const images = [...text.matchAll(/^\s*image:\s*["']?([^\s"']+)/gm)].map((m) => m[1]!).slice(0, 5)
    if (images.length) detected.push(`compose images: ${images.join(", ")}`)
    checks.push(`  # ${compose} found: a check that starts containers or talks to a database should list its images (images: [${images.map((i) => `"${i}"`).join(", ")}]) and the env names it reads, or be marked noCache: true`)
  }
  const make = read("Makefile")
  if (make) for (const target of ["test", "lint", "check"]) if (new RegExp(`^${target}:`, "m").test(make) && !checks.some((c) => c.includes(`id: ${target}\n`))) { detected.push(`make ${target}`); add(`make-${target}`, `make ${target}`, ["inputs: [\"**\"]"]) }
  const yaml = [`version: 1`, `toolchain: [node -v]`, `checks:`, ...(checks.length ? checks : ["  # nothing recognized: add checks like `- id: unit` + `command: ...` + `inputs: [globs]`"])].join("\n") + "\n"
  return { yaml, detected }
}
