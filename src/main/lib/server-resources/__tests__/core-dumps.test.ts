import { mkdirSync, mkdtempSync, existsSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { isElfCore, removeCoreFiles } from "../core-dumps"

function elf(type: number, size: number): Buffer {
  const buffer = Buffer.alloc(size)
  buffer.set([0x7f, 0x45, 0x4c, 0x46, 2, 1], 0)
  buffer.writeUInt16LE(type, 16)
  return buffer
}

describe("core dump sweep", () => {
  it("removes real core files in a worktree and leaves everything else", () => {
    const root = mkdtempSync(join(tmpdir(), "core-"))
    mkdirSync(join(root, "frontend"))
    mkdirSync(join(root, "node_modules"))
    mkdirSync(join(root, "core")) // a folder called core (a source dir)
    writeFileSync(join(root, "core.1234"), elf(4, 2 * 1024 * 1024))
    writeFileSync(join(root, "frontend", "core"), elf(4, 2 * 1024 * 1024))
    writeFileSync(join(root, "node_modules", "core"), elf(4, 2 * 1024 * 1024))
    writeFileSync(join(root, "core.txt"), elf(4, 2 * 1024 * 1024))
    writeFileSync(join(root, "corebin"), elf(4, 2 * 1024 * 1024))
    writeFileSync(join(root, "frontend", "core.99"), Buffer.from("not an elf file".repeat(200_000))) // text called core.99
    writeFileSync(join(root, "core.5"), elf(2, 2 * 1024 * 1024)) // an executable, not a dump
    const result = removeCoreFiles(root)
    expect(result.removed.map((path) => path.slice(root.length)).sort()).toEqual(["/core.1234", "/frontend/core"])
    expect(result.bytes).toBe(4 * 1024 * 1024)
    expect(existsSync(join(root, "core.5"))).toBe(true)
    expect(existsSync(join(root, "node_modules", "core"))).toBe(true)
    expect(existsSync(join(root, "frontend", "core.99"))).toBe(true)
  })

  it("ignores small files and a missing folder", () => {
    const root = mkdtempSync(join(tmpdir(), "core-"))
    writeFileSync(join(root, "core"), elf(4, 1000))
    expect(removeCoreFiles(root).removed).toEqual([])
    expect(removeCoreFiles(join(root, "nope")).removed).toEqual([])
    expect(isElfCore(join(root, "core"))).toBe(true)
  })
})
