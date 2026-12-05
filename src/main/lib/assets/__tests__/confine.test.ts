/**
 * Path confinement of the asset layer (server-runtime slice S15): lexical
 * rejection of traversal, physical rejection of symlinks that leave the root,
 * and the `<kind>/<id>/<safeName>` layout. Plain vitest, no SQLite.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  assertSafeRelativePath,
  assetRelativePath,
  ConfinementError,
  isInsideRootSync,
  resolveInsideRootSync,
  safeFileName,
} from "../confine"

let dirs: string[] = []
function tempDir(prefix = "gora-confine-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  dirs = []
})

describe("resolveInsideRootSync", () => {
  it("resolves a nested file to its real path", () => {
    const root = tempDir()
    mkdirSync(join(root, "diary-attachment", "id1"), { recursive: true })
    writeFileSync(join(root, "diary-attachment", "id1", "a.txt"), "x")
    expect(resolveInsideRootSync(root, "diary-attachment/id1/a.txt")).toBe(
      realpathSync(join(root, "diary-attachment", "id1", "a.txt")),
    )
  })

  it("rejects malformed relative paths before touching the disk", () => {
    const root = tempDir()
    for (const rel of ["", "../x", "k/../../x", "/etc/passwd", "k//x", "k/./x", "k\\x", "a\0b", "."]) {
      expect(() => resolveInsideRootSync(root, rel), JSON.stringify(rel)).toThrow(ConfinementError)
      expect(() => assertSafeRelativePath(rel), JSON.stringify(rel)).toThrow(ConfinementError)
    }
  })

  it("refuses symlinks planted inside the root that point outside it", () => {
    const root = tempDir()
    const outside = tempDir("gora-outside-")
    writeFileSync(join(outside, "secret"), "s")
    mkdirSync(join(root, "k"))
    symlinkSync(join(outside, "secret"), join(root, "k", "file-link"))
    symlinkSync(outside, join(root, "k", "dir-link"))
    expect(() => resolveInsideRootSync(root, "k/file-link")).toThrow(ConfinementError)
    expect(() => resolveInsideRootSync(root, "k/dir-link/secret")).toThrow(ConfinementError)
  })

  it("follows a symlink that stays inside the root", () => {
    const root = tempDir()
    mkdirSync(join(root, "k"))
    writeFileSync(join(root, "k", "real.txt"), "r")
    symlinkSync(join(root, "k", "real.txt"), join(root, "k", "alias.txt"))
    expect(resolveInsideRootSync(root, "k/alias.txt")).toBe(realpathSync(join(root, "k", "real.txt")))
  })

  it("reports a missing target as ENOENT, not as a confinement error", () => {
    const root = tempDir()
    let caught: unknown
    try {
      resolveInsideRootSync(root, "k/absent.txt")
    } catch (error) {
      caught = error
    }
    expect(caught).not.toBeInstanceOf(ConfinementError)
    expect((caught as NodeJS.ErrnoException).code).toBe("ENOENT")
  })
})

describe("isInsideRootSync", () => {
  it("is true only for existing paths physically inside the root", () => {
    const root = tempDir()
    const outside = tempDir("gora-outside-")
    mkdirSync(join(root, "sub"))
    writeFileSync(join(root, "sub", "in.txt"), "1")
    writeFileSync(join(outside, "out.txt"), "2")
    symlinkSync(join(outside, "out.txt"), join(root, "sub", "escape.txt"))
    expect(isInsideRootSync(root, join(root, "sub", "in.txt"))).toBe(true)
    expect(isInsideRootSync(root, join(outside, "out.txt"))).toBe(false)
    expect(isInsideRootSync(root, join(root, "sub", "escape.txt"))).toBe(false)
    expect(isInsideRootSync(root, root)).toBe(false)
    expect(isInsideRootSync(root, join(root, "missing"))).toBe(false)
    expect(isInsideRootSync(join(root, "no-such-root"), join(root, "sub", "in.txt"))).toBe(false)
  })
})

describe("names and layout", () => {
  it("keeps file names portable and never empty", () => {
    expect(safeFileName("../../etc/passwd")).toBe("passwd")
    expect(safeFileName("..\\..\\x.png")).toBe("x.png")
    expect(safeFileName("Видео запись.mp4")).toBe("_ _.mp4")
    expect(safeFileName("")).toBe("file")
    expect(safeFileName("...")).toBe("file")
    expect(safeFileName("a".repeat(300)).length).toBe(120)
  })

  it("builds <kind>/<id>/<safeName> and validates kind and id", () => {
    expect(assetRelativePath("diary-attachment", "k1abc2def3", "My Clip (1).mov")).toBe(
      "diary-attachment/k1abc2def3/My Clip (1).mov",
    )
    expect(() => assetRelativePath("../evil", "k1abc2def3", "x")).toThrow(ConfinementError)
    expect(() => assetRelativePath("diary-attachment", "../id", "x")).toThrow(ConfinementError)
    expect(() => assetRelativePath("diary-attachment", "UPPER", "x")).toThrow(ConfinementError)
  })
})
