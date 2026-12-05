import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { planProjectFolder } from "../pack-folder"

let tmp: string
beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), "gora-pack-mirror-")) })
afterEach(() => { rmSync(tmp, { recursive: true, force: true }) })

function write(root: string, rel: string, text = rel) {
  const path = join(root, ...rel.split("/"))
  mkdirSync(join(path, ".."), { recursive: true })
  writeFileSync(path, text)
}
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { cwd, stdio: "pipe" })
const paths = (plan: Awaited<ReturnType<typeof planProjectFolder>>) => plan.entries.map((entry) => entry.path).sort()
const KEY = "sk-ant-" + "a".repeat(40)

describe("the secret denylist of the Mac mirror (denySecrets)", () => {
  it("keeps secret-like files and folders on the Mac in a folder without git, and lists them by name", async () => {
    const root = join(tmp, "plain")
    write(root, "src/index.ts")
    write(root, ".env")
    write(root, ".env.example")
    write(root, "certs/server.pem")
    write(root, "certs/readme.md")
    write(root, "id_rsa")
    write(root, "id_ed25519.pub")
    write(root, "store.p12")
    write(root, "app.keystore")
    write(root, "credentials.json")
    write(root, "secrets.yml")
    write(root, ".npmrc")
    write(root, ".netrc")
    write(root, ".aws/config")
    write(root, ".ssh/known_hosts")
    write(root, "secrets/token.txt")
    write(root, "node_modules/a/index.js")
    write(root, ".venv/bin/python")
    const plan = await planProjectFolder(root, { denySecrets: true })
    // an example env file carries no secret and travels
    expect(paths(plan).filter((p) => !p.endsWith("/") && !["src", "certs"].includes(p))).toEqual([".env.example", "certs/readme.md", "src/index.ts"])
    expect([...plan.skippedSecrets].sort()).toEqual([
      ".aws/", ".env", ".netrc", ".npmrc", ".ssh/", "app.keystore", "certs/server.pem", "credentials.json", "id_ed25519.pub", "id_rsa", "secrets.yml", "secrets/", "store.p12",
    ])
    expect(plan.files).toBe(3)
  })

  it("keeps the config files and key stores that used to slip through on the Mac", async () => {
    const root = join(tmp, "gaps")
    write(root, "src/index.ts")
    for (const name of [".envrc", "app.env", "config/prod.env", ".git-credentials", ".pypirc", ".htpasswd", ".s3cfg", ".dockercfg", "kubeconfig", ".kube/config", ".docker/config.json", "infra/state.tfstate", "infra/prod.tfvars", "vault.kdbx", "client.ovpn"]) write(root, name)
    const plan = await planProjectFolder(root, { denySecrets: true })
    expect(paths(plan).filter((p) => !p.endsWith("/") && p !== "src" && p !== "config" && p !== "infra")).toEqual(["src/index.ts"])
    for (const name of [".envrc", "app.env", "config/prod.env", ".git-credentials", ".pypirc", ".htpasswd", ".s3cfg", ".dockercfg", "kubeconfig", ".kube/", ".docker/", "infra/state.tfstate", "infra/prod.tfvars", "vault.kdbx", "client.ovpn"]) {
      expect(plan.skippedSecrets, name).toContain(name)
    }
  })

  it("keeps any text file that holds a key-shaped string on the Mac (the scanner), not only config files", async () => {
    const root = join(tmp, "cfg")
    write(root, "settings.json", JSON.stringify({ apiKey: KEY }))
    write(root, "ok.json", JSON.stringify({ name: "x" }))
    write(root, "notes.txt", KEY)
    write(root, "app/client.py", `API = "${KEY}"\n`)
    write(root, "run.sh", `export K=${KEY}\n`)
    write(root, "docs/guide.md", `key: ${KEY}\n`)
    write(root, "src/clean.js", "const a = 1\n")
    const plan = await planProjectFolder(root, { denySecrets: true })
    expect([...plan.skippedSecrets].sort()).toEqual(["app/client.py", "docs/guide.md", "notes.txt", "run.sh", "settings.json"])
    expect(paths(plan).filter((p) => !["app", "docs", "src"].includes(p))).toEqual(["ok.json", "src/clean.js"])
  })

  it("scans the first megabyte of a large file, and does not read a binary file as text", async () => {
    const root = join(tmp, "big")
    write(root, "big-config.json", `{"k":"${KEY}"}${" ".repeat(600 * 1024)}`)
    write(root, "image.bin", `\u0000\u0000${KEY}`)
    write(root, "plain.txt", "ok")
    const plan = await planProjectFolder(root, { denySecrets: true })
    expect(plan.skippedSecrets).toEqual(["big-config.json"])
    expect(paths(plan)).toEqual(["image.bin", "plain.txt"])
  })

  it("a git repository: secret-like files that git would send stay too, and .git itself never travels (hooks, config and history stay on the Mac)", async () => {
    const root = join(tmp, "repo")
    mkdirSync(root)
    git(root, "init", "-q")
    write(root, "app.py")
    write(root, ".env")
    write(root, "keys/id_rsa")
    git(root, "add", "app.py")
    git(root, "commit", "-qm", "first")
    git(root, "branch", "secrets-fix")
    const plan = await planProjectFolder(root, { denySecrets: true })
    const listed = paths(plan)
    expect(plan.isGitRepo).toBe(true)
    expect(listed).toContain("app.py")
    expect(listed.filter((p) => p === ".git" || p.startsWith(".git/"))).toEqual([])
    expect(listed).not.toContain(".env")
    expect(listed).not.toContain("keys/id_rsa")
    expect(plan.skippedSecrets).toEqual(expect.arrayContaining([".env", "keys/id_rsa"]))
  })

  it("without the option a git folder still sends its .git (the import «С этого Mac» is unchanged)", async () => {
    const root = join(tmp, "plainimport")
    mkdirSync(root)
    git(root, "init", "-q")
    write(root, "a.txt")
    git(root, "add", "a.txt")
    git(root, "commit", "-qm", "first")
    expect(paths(await planProjectFolder(root))).toEqual(expect.arrayContaining(["a.txt", ".git/HEAD"]))
  })

  it("a remote URL with a password in .git/config cannot travel: the mirror sends no .git at all", async () => {
    const root = join(tmp, "withpass")
    mkdirSync(root)
    git(root, "init", "-q")
    write(root, "a.txt")
    git(root, "add", "a.txt")
    git(root, "commit", "-qm", "first")
    git(root, "remote", "add", "origin", "https://user:hunter2@github.com/o/r.git")
    const plan = await planProjectFolder(root, { denySecrets: true })
    expect(paths(plan)).toEqual(["a.txt"])
  })

  it("a root that is a link, or lies behind one, is refused: the card names the folder that is copied, never another one", async () => {
    const real = join(tmp, "Documents")
    write(real, "private/diary.txt")
    symlinkSync(real, join(tmp, "app"))
    write(real, "x.txt")
    await expect(planProjectFolder(join(tmp, "app"), { denySecrets: true })).rejects.toMatchObject({ code: "BAD_REQUEST" })
    mkdirSync(join(tmp, "plain"))
    symlinkSync(real, join(tmp, "plain", "inner"))
    await expect(planProjectFolder(join(tmp, "plain", "inner"), { denySecrets: true })).rejects.toMatchObject({ code: "BAD_REQUEST" })
    // the real folder (spelled as the system spells it, a trailing slash included) is fine
    const plan = await planProjectFolder(realpathSync(real) + "/", { denySecrets: true })
    expect(paths(plan)).toContain("x.txt")
    // the plain import (no mirror) follows the link as before
    expect(paths(await planProjectFolder(join(tmp, "app")))).toContain("x.txt")
  })

  it("without the option the existing import is unchanged (secret names travel as before)", async () => {
    const root = join(tmp, "plain")
    write(root, ".env")
    write(root, "a.txt")
    const plan = await planProjectFolder(root)
    expect(paths(plan)).toEqual([".env", "a.txt"])
    expect(plan.skippedSecrets).toEqual([])
  })
})
