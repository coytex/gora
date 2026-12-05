/**
 * A branch merge works on a machine with no git identity, and runs the project's checks after it (the result says which
 * failed); the preview lists the checks that will run, or says there are none.
 */
import { execFileSync } from "node:child_process"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import * as branches from "../service"
import { identityArgs } from "../../project-orchestrator/git"
import { git, makeFixture, write, type Fixture } from "./helpers"

const IDENTITY_ENV = ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"] as const
let saved: Record<string, string | undefined> = {}
let f: Fixture

beforeEach(() => {
  f = makeFixture()
  saved = Object.fromEntries([...IDENTITY_ENV, "GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "HOME"].map((k) => [k, process.env[k]]))
  // no identity anywhere: not in the environment, not in a global or system config, not in the repository
  for (const k of IDENTITY_ENV) delete process.env[k]
  Object.assign(process.env, { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", HOME: mkdtempSync(join(tmpdir(), "gora-nohome-")) })
})
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
})

const withChecks = (scripts: Record<string, string>) => {
  write(f.code, "package.json", JSON.stringify({ name: "shop", scripts }))
  git(f.code, "add", "-A")
  git(f.code, "commit", "-qm", "checks")
}

describe("branch merge without a git identity", () => {
  it("identityArgs gives -c arguments only for what is missing", async () => {
    expect(await identityArgs(f.code)).toEqual(["-c", "user.name=Gora", "-c", "user.email=gora@localhost"])
    git(f.code, "config", "user.name", "Owner")
    expect(await identityArgs(f.code)).toEqual(["-c", "user.email=gora@localhost"])
    git(f.code, "config", "user.email", "o@o")
    expect(await identityArgs(f.code)).toEqual([])
  })

  it("merges (and commits the uncommitted work first) as Gora, and writes no config", async () => {
    const r = await branches.merge("p", "worktrees-design", true, f.deps)
    expect(r.ok && r.outcome.merged).toBe(true)
    expect(execFileSync("git", ["log", "-1", "--format=%an <%ae>"], { cwd: f.code, encoding: "utf8" }).trim()).toBe("Gora <gora@localhost>")
    expect(execFileSync("git", ["log", "-1", "--format=%an", "design"], { cwd: f.code, encoding: "utf8" }).trim()).toBe("Gora")
    expect(() => execFileSync("git", ["config", "--local", "--get", "user.name"], { cwd: f.code, stdio: "pipe" })).toThrow()
  })
})

describe("checks around a branch merge", () => {
  it("the preview says no checks run when the project has none", async () => {
    const r = await branches.mergePreview("p", "worktrees-design", f.deps)
    expect(r.ok && r.preview.checks).toEqual([])
  })

  it("the preview lists the checks, and the merge reports each one's result", async () => {
    // git identity for the setup commit only
    Object.assign(process.env, { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" })
    withChecks({ typecheck: "node -e \"process.exit(1)\"", test: "node -e \"process.exit(0)\"" })
    for (const k of IDENTITY_ENV) delete process.env[k]
    const preview = await branches.mergePreview("p", "worktrees-design", f.deps)
    expect(preview.ok && preview.preview.checks).toEqual(["npm run typecheck", "npm run test"])
    const r = await branches.merge("p", "worktrees-design", true, f.deps)
    expect(r.ok && r.outcome.merged).toBe(true)
    const checks = r.ok ? r.outcome.checks : []
    expect(checks?.map((c) => [c.command, c.ok])).toEqual([["npm run typecheck", false], ["npm run test", true]])
    expect(checks?.[0]?.output).toBeTruthy()
  })
})
