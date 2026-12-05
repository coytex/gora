import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { commitBaseline, headFiles, manifestOf, readHeadBytes } from "../git"
import { commitAll, git, tempDir, writeTree } from "./helpers"

describe("the baseline never runs what came with the copied folder", () => {
  it("a copied .git with a hook and an fsmonitor command is deleted unread: neither runs, and its history does not carry over", async () => {
    const copy = tempDir("gora-mirror-hooks-")
    const marker = join(tempDir("gora-mirror-marker-"), "ran")
    writeTree(copy, { "a.md": "alpha\n" })
    git(copy, "init", "-q")
    git(copy, "add", "-A")
    git(copy, "commit", "-qm", "old history with a deleted secret")
    for (const hook of ["pre-commit", "commit-msg", "post-commit"]) {
      writeFileSync(join(copy, ".git", "hooks", hook), `#!/bin/sh\ntouch ${marker}\n`)
      chmodSync(join(copy, ".git", "hooks", hook), 0o755)
    }
    writeFileSync(join(copy, ".git", "config"), `[core]\n\tfsmonitor = touch ${marker}; echo\n\thooksPath = ${join(copy, ".git", "hooks")}\n[remote "origin"]\n\turl = https://user:pw@example.com/r.git\n`)
    writeTree(copy, { "b.md": "bravo\n" })
    await commitBaseline(copy)
    expect(existsSync(marker)).toBe(false)
    expect(git(copy, "log", "--format=%s").trim()).toBe("Gora: Mac mirror baseline")
    expect(readFileSync(join(copy, ".git", "config"), "utf8")).not.toContain("example.com")
  })

  it("a nested repository inside the folder cannot make git run its fsmonitor either", async () => {
    const copy = tempDir("gora-mirror-nested-")
    const marker = join(tempDir("gora-mirror-marker-"), "ran")
    writeTree(copy, { "a.md": "alpha\n", "sub/x.md": "x\n" })
    git(join(copy, "sub"), "init", "-q")
    git(join(copy, "sub"), "add", "-A")
    git(join(copy, "sub"), "commit", "-qm", "n")
    writeFileSync(join(copy, "sub", ".git", "config"), `[core]\n\tfsmonitor = touch ${marker}; echo\n`)
    await commitBaseline(copy)
    expect(existsSync(marker)).toBe(false)
  })
})

describe("the copy keeps its bytes: line endings and filters are not applied", () => {
  it("CRLF files under text=auto / eol rules are committed, hashed and read back byte for byte", async () => {
    const copy = tempDir("gora-mirror-eol-")
    mkdirSync(copy, { recursive: true })
    writeFileSync(join(copy, ".gitattributes"), "* text=auto\n*.txt text eol=lf\n*.bat text eol=crlf\n*.dat filter=shout\n")
    writeFileSync(join(copy, "win.md"), "one\r\ntwo\r\n")
    writeFileSync(join(copy, "unix.txt"), "one\r\ntwo\r\n")
    writeFileSync(join(copy, "run.bat"), "echo a\necho b\n")
    writeFileSync(join(copy, "f.dat"), "keep me\n")
    const base = await commitBaseline(copy)
    const manifest = await manifestOf(copy)
    const paths = ["win.md", "unix.txt", "run.bat", "f.dat"]
    const heads = await headFiles(copy, base, paths)
    for (const path of paths) expect(heads.get(path)?.sha256, path).toBe(manifest[path]?.sha256)
    expect((await readHeadBytes(copy, base, "win.md")).toString()).toBe("one\r\ntwo\r\n")
    expect((await readHeadBytes(copy, base, "unix.txt")).toString()).toBe("one\r\ntwo\r\n")
    expect((await readHeadBytes(copy, base, "run.bat")).toString()).toBe("echo a\necho b\n")
  })

  it("an agent's edit committed with plain git in the copy keeps CRLF too (the attributes override outranks the folder's own)", async () => {
    const copy = tempDir("gora-mirror-eol2-")
    writeFileSync(join(copy, ".gitattributes"), "* text=auto eol=lf\n")
    writeFileSync(join(copy, "win.md"), "one\r\ntwo\r\n")
    const base = await commitBaseline(copy)
    writeFileSync(join(copy, "win.md"), "one\r\ntwo\r\nthree\r\n")
    commitAll(copy, "agent edit")
    const head = git(copy, "rev-parse", "HEAD").trim()
    expect(head).not.toBe(base)
    expect((await readHeadBytes(copy, head, "win.md")).toString()).toBe("one\r\ntwo\r\nthree\r\n")
  })
})
