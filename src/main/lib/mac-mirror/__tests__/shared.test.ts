import { describe, expect, it } from "vitest"
import { computeChangeSet, confineMacPath, isAutorunPath, isInternalPath, isSecretPath, normalizeMacRoot, refusalFor, safeRelativePath, type HeadFile } from "../../../../shared/mac-mirror"

const file = (sha256: string, exec = false): HeadFile => ({ kind: "file", sha256, size: 1, exec })
const entry = (sha256: string, extra = {}) => ({ sha256, mode: 0o644, size: 1, ...extra })

describe("the secret denylist", () => {
  it("names secrets by file and by folder", () => {
    for (const path of [".env", ".env.local", "app/.env.production", "certs/server.pem", "k.key", "id_rsa", "id_rsa.pub", "id_ed25519", "x/store.p12", "a.keystore", "credentials.json", "credentials", "secrets.yml", "secrets/a.txt", ".npmrc", ".netrc", ".aws/config", "home/.ssh/known_hosts", ".gnupg/x", "SECRETS.json"]) {
      expect(isSecretPath(path), path).toBe(true)
    }
    for (const path of ["README.md", "src/environment.ts", "envoy.yaml", "keyboard.ts", "monkey.py", "secretary.md", "docs/credits.md", "src/index.ts"]) {
      expect(isSecretPath(path), path).toBe(false)
    }
  })
  it("also names the config files that were missing: .envrc, app.env, tokens of package tools, state and key stores", () => {
    for (const path of [".envrc", "app.env", "config/prod.env", ".git-credentials", ".pypirc", ".htpasswd", ".s3cfg", ".dockercfg", "kubeconfig", "kubeconfig-prod", ".kube/config", ".docker/config.json", "infra/terraform.tfstate", "terraform.tfstate.backup", "prod.tfvars", "vault.kdbx", "vault.kdb", "client.ovpn", "backup.gpg", "key.asc", "store.jceks", ".terraform/terraform.tfstate"]) {
      expect(isSecretPath(path), path).toBe(true)
    }
    for (const path of [".env.example", ".env.sample", ".env.template", "app/.env.example", "src/environment.ts", "docs/envoy.md", "main.tf", "variables.tf"]) {
      expect(isSecretPath(path), path).toBe(false)
    }
  })
  it("names the files that run by themselves, and leaves package.json and Makefile alone", () => {
    for (const path of [".envrc", ".vscode/tasks.json", "app/.VSCODE/Tasks.json", ".husky/pre-commit", "x/.husky/_/husky.sh", ".githooks/commit-msg"]) expect(isAutorunPath(path), path).toBe(true)
    for (const path of ["package.json", "Makefile", "husky.md", "scripts/build.sh", "src/claude.md.txt", ".github/CODEOWNERS", "docs/vscode.md"]) expect(isAutorunPath(path), path).toBe(false)
  })
  it("also names what runs code when a folder is opened in Claude Code, VS Code, mise, a dev container or an editor", () => {
    const paths = [
      ".claude/settings.json", ".claude/hooks/pre.sh", "sub/.Claude/settings.local.json", ".mcp.json", "pkg/.mcp.json", ".vscode/settings.json", ".vscode/launch.json",
      ".devcontainer/devcontainer.json", ".devcontainer.json", ".mise.toml", "mise.toml", ".config/mise/config.toml", ".tool-versions", ".cursor/rules/a.mdc",
      ".idea/workspace.xml", ".zed/settings.json", ".fleet/settings.json", ".github/workflows/ci.yml", ".pre-commit-config.yaml", ".gitattributes", ".gitmodules",
      ".lefthook.yml", "lefthook.yml", ".yarnrc.yml", ".envrc",
    ]
    for (const path of paths) {
      expect(isAutorunPath(path), path).toBe(true)
      expect(refusalFor("/Users/o/App", path), path).not.toBeNull()
    }
    expect(refusalFor("/Users/o/App", ".vscode/tasks.json")).toBe("autorun")
    expect(refusalFor("/Users/o/App", ".husky/pre-commit")).toBe("autorun")
    expect(refusalFor("/Users/o/App", ".githooks/pre-push")).toBe("autorun")
    expect(refusalFor("/Users/o/App", ".envrc")).toBe("secret")
    expect(refusalFor("/Users/o/App", "package.json")).toBeNull()
  })
  it("refuses what the desktop left out of the copy by content (any case, a skipped folder too) before anything is read", () => {
    const skipped = new Set(["config.json", "app/settings.yml", "vault/"])
    expect(refusalFor("/Users/o/App", "Config.JSON", skipped)).toBe("secret")
    expect(refusalFor("/Users/o/App", "app/settings.yml", skipped)).toBe("secret")
    expect(refusalFor("/Users/o/App", "vault/deep/a.txt", skipped)).toBe("secret")
    expect(refusalFor("/Users/o/App", "app/other.yml", skipped)).toBeNull()
    expect(refusalFor("/Users/o/App", "config.json")).toBeNull()
  })
  it("treats .git, .gora and rebuilt folders as internal, in any case", () => {
    for (const path of [".git/config", ".GIT/x", "a/.git/HEAD", "node_modules/a", "pkg/node_modules/a", ".venv/bin/x", "venv/x", "__pycache__/a.pyc", ".gora/RUN.md"]) expect(isInternalPath(path), path).toBe(true)
    for (const path of ["src/gitignore.txt", "dist/app.js", "docs/gora.md"]) expect(isInternalPath(path), path).toBe(false)
  })
  it("refusalFor: outside, then internal, then secret", () => {
    expect(refusalFor("/Users/o/App", "../x")).toBe("outside")
    expect(refusalFor("/Users/o/App", ".git/x")).toBe("internal")
    expect(refusalFor("/Users/o/App", ".env")).toBe("secret")
    expect(refusalFor("/Users/o/App", "src/a.ts")).toBeNull()
  })
})

describe("confinement", () => {
  it("normalises the Mac folder and refuses odd ones", () => {
    expect(normalizeMacRoot("/Users/o/App/")).toBe("/Users/o/App")
    expect(normalizeMacRoot("/Users//o///App")).toBe("/Users/o/App")
    for (const bad of ["Users/o", "/Users/../etc", "/Users/o/./x", "/", "", "/a\\b", "/a\0b"]) expect(normalizeMacRoot(bad), bad).toBeNull()
  })
  it("keeps relative paths inside, in every spelling of escape", () => {
    expect(confineMacPath("/Users/o/App", "src/a.ts")).toBe("/Users/o/App/src/a.ts")
    for (const bad of ["", "/abs", "../a", "a/..", "a/../b", "a//b", "./a", "a/.", "a\\b", "a\0", "x".repeat(5000)]) {
      expect(safeRelativePath(bad), bad).toBeNull()
      expect(confineMacPath("/Users/o/App", bad), bad).toBeNull()
    }
    expect(confineMacPath("relative", "a")).toBeNull()
  })
})

describe("computeChangeSet", () => {
  const manifest = { "a.md": entry("A1"), "b.md": entry("B1"), "gone.md": entry("G1"), "kept.md": entry("MAC", { keep: "K2" }), "absent.md": entry("", { keep: "X9" }), "del-kept.md": entry("MAC", { keep: "deleted" }) }
  it("finds changed, added and deleted among the candidates, ignoring what equals the manifest", () => {
    const head = new Map<string, HeadFile | null>([["a.md", file("A2")], ["b.md", file("B1")], ["new.md", file("N1", true)], ["gone.md", null]])
    const changes = computeChangeSet(manifest, ["a.md", "b.md", "new.md", "gone.md", "unrelated.md"], head)
    expect(changes.map((c) => `${c.kind}:${c.path}`)).toEqual(["deleted:gone.md", "changed:a.md", "added:new.md"])
    expect(changes.find((c) => c.path === "new.md")?.target?.exec).toBe(true)
  })
  it("does not offer again what the owner kept as it is on the Mac, until the agent changes it again", () => {
    const kept = computeChangeSet(manifest, ["kept.md", "absent.md", "del-kept.md"], new Map<string, HeadFile | null>([["kept.md", file("K2")], ["absent.md", file("X9")], ["del-kept.md", null]]))
    expect(kept).toEqual([])
    const again = computeChangeSet(manifest, ["kept.md", "absent.md"], new Map<string, HeadFile | null>([["kept.md", file("K3")], ["absent.md", file("X10")]]))
    expect(again.map((c) => `${c.kind}:${c.path}`)).toEqual(["changed:kept.md", "added:absent.md"])
  })
  it("a candidate listed twice is one change", () => {
    expect(computeChangeSet({}, ["x", "x"], new Map([["x", file("1")]]))).toHaveLength(1)
  })
})
