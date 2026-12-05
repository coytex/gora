/**
 * The skills the installer puts in the shared skills folder pass the private
 * execution attestation: ~/.claude/skills links to the folder, the folder is a
 * linked root, and what is inside is real files (a directory link inside would
 * be refused).
 */
import { createHash } from "node:crypto"
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { attestPrivateAdapter, probePrivatePersistenceBoundary } from "../../private-execution/attestation"
import type { PrivateProviderAdapter } from "../../private-execution/contracts"
import { createServerTarget } from "../server-target"
import { CLI_ANYTHING } from "../registry"
import { serverToolPaths } from "../paths"
import type { Runner } from "../runner"

const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })

const COMMIT = CLI_ANYTHING.git!.commit

async function installedHome() {
  const home = await realpath(await mkdtemp(join(tmpdir(), "gora-attest-")))
  roots.push(home)
  const shared = join(home, ".agents", "skills")
  const paths = serverToolPaths(home)
  let installed = false
  let checkedOut = false
  const run: Runner = async (file, args) => {
    if (file === "python3" && args[0] === "--version") return { code: 0, stdout: "Python 3.11.2", stderr: "" }
    if (file === "python3") { await mkdir(paths.bin, { recursive: true }); await writeFile(join(paths.bin, "python"), ""); await chmod(join(paths.bin, "python"), 0o755); return { code: 0, stdout: "", stderr: "" } }
    if (file.endsWith("/python") && args[1] === "pip") { installed = true; await writeFile(join(paths.bin, "cli-hub"), ""); await chmod(join(paths.bin, "cli-hub"), 0o755); return { code: 0, stdout: "", stderr: "" } }
    if (file.endsWith("/python")) return installed ? { code: 0, stdout: "0.4.1", stderr: "" } : { code: 1, stdout: "", stderr: "" }
    if (file === "git" && args.includes("rev-parse")) return checkedOut ? { code: 0, stdout: `${COMMIT}\n`, stderr: "" } : { code: 128, stdout: "", stderr: "" }
    if (file === "git" && args.includes("checkout")) {
      const dir = args[1]!
      checkedOut = true
      for (const rel of ["cli-hub-meta-skill/SKILL.md", "codex-skill/SKILL.md", "codex-skill/agents/openai.yaml", "cli-anything-plugin/HARNESS.md", "cli-anything-plugin/commands/a.md", "cli-anything-plugin/guides/g.md", "docs/PREVIEW_PROTOCOL.md", "cli-anything-plugin/repl_skin.py", "cli-anything-plugin/preview_bundle.py", "cli-anything-plugin/skill_generator.py", "cli-anything-plugin/templates/t"]) {
        await mkdir(join(dir, rel, ".."), { recursive: true })
        await writeFile(join(dir, rel), "x")
      }
    }
    return { code: 0, stdout: "", stderr: "" }
  }
  await createServerTarget({ home, run, isRoot: () => false, skillsDir: async () => { await mkdir(shared, { recursive: true }); return shared } }).install(CLI_ANYTHING, { force: false })
  // What ensureSharedSkillsLayout does for Claude: ~/.claude/skills is a link to the shared folder.
  const native = join(home, ".claude")
  await mkdir(native)
  await symlink(shared, join(native, "skills"), "dir")
  return { home, shared, native }
}

const adapterFor = (native: string): PrivateProviderAdapter => ({
  providerId: "claude-code",
  mode: "claude-no-session-persistence",
  nativeLogRoots: [native],
  fingerprint: async () => createHash("sha256").update("fixture").digest("hex"),
  execute: async () => "PRIVATE_CANARY_OK",
})
const attest = (native: string, gora: string, linkedRoots?: string[]) =>
  attestPrivateAdapter({
    adapter: adapterFor(native),
    model: "exact-model",
    goraProfileRoots: [gora],
    ...(linkedRoots ? { linkedRoots } : {}),
    persistenceProbe: (canary) => {
      const stored: unknown[] = []
      return probePrivatePersistenceBoundary({ canary, persist: (chunk) => stored.push(structuredClone(chunk)), readBack: () => stored })
    },
  })

describe("installed skills and the private execution attestation", () => {
  it("passes with the shared skills folder as a linked root", async () => {
    const { home, shared, native } = await installedHome()
    const gora = join(home, "gora")
    await mkdir(gora)
    await expect(attest(native, gora, [shared])).resolves.toBeDefined()
  })

  it("is refused when the same folder is not a linked root (why the skills are real folders, not links to ~/.gora-tools)", async () => {
    const { home, native } = await installedHome()
    const gora = join(home, "gora")
    await mkdir(gora)
    await expect(attest(native, gora)).rejects.toBeDefined()
  })
})
