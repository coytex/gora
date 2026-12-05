/**
 * Source-profile fence marker (plain vitest, no SQLite): what the desktop
 * honours at startup (the marker itself was written by the one-off transfer cutover).
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import {
  assertProfileNotFenced,
  clearTransferFence,
  describeFenceRu,
  fencePath,
  findDatabaseHolders,
  ProfileFencedError,
  readTransferFence,
  writeTransferFence,
} from "../fence"

let dataDir: string

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "gora-fence-"))
})

afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true })
})

describe("transfer fence marker", () => {
  it("blocks local writers while set and is removed only by the same transfer", () => {
    expect(readTransferFence(dataDir)).toBeNull()
    expect(() => assertProfileNotFenced(dataDir)).not.toThrow()

    writeTransferFence(dataDir, { version: 1, transferId: "t-abc-0001", fencedAt: 1_800_000_000_000, reason: "cutover" })
    expect(readTransferFence(dataDir)).toMatchObject({ transferId: "t-abc-0001" })
    expect(() => assertProfileNotFenced(dataDir)).toThrow(ProfileFencedError)
    expect(describeFenceRu(readTransferFence(dataDir)!)).toContain("удалите маркер")

    expect(() => clearTransferFence(dataDir, "t-other-0002")).toThrow(/fenced by transfer t-abc-0001/)
    expect(readTransferFence(dataDir)).not.toBeNull()
    expect(clearTransferFence(dataDir, "t-abc-0001")).toBe(true)
    expect(readTransferFence(dataDir)).toBeNull()
    expect(clearTransferFence(dataDir, "t-abc-0001")).toBe(false)
  })

  it("treats an unreadable marker as fenced and an activated fence as permanent in its message", () => {
    writeFileSync(fencePath(dataDir), "not json")
    const fence = readTransferFence(dataDir)
    expect(fence).toMatchObject({ transferId: "unknown" })
    expect(() => assertProfileNotFenced(dataDir)).toThrow(ProfileFencedError)
    writeTransferFence(dataDir, { version: 1, transferId: "t-abc-0001", fencedAt: 1, reason: "cutover", activatedAt: 2 })
    expect(describeFenceRu(readTransferFence(dataDir)!)).toContain("подключитесь к серверу")
    expect(JSON.parse(readFileSync(fencePath(dataDir), "utf8"))).toMatchObject({ activatedAt: 2 })
  })

  it("reports database holders from lsof output and null when lsof is unavailable", () => {
    const db = join(dataDir, "agents.db")
    writeFileSync(db, "")
    const withHolders = findDatabaseHolders(db, (() => ({ status: 0, stdout: "123\n456\n123\n", stderr: "" })) as never)
    expect(withHolders).toEqual([123, 456])
    const none = findDatabaseHolders(db, (() => ({ status: 1, stdout: "", stderr: "" })) as never)
    expect(none).toEqual([])
    const missing = findDatabaseHolders(db, (() => ({ error: new Error("ENOENT"), stdout: "", stderr: "" })) as never)
    expect(missing).toBeNull()
    expect(findDatabaseHolders(join(dataDir, "absent.db"))).toEqual([])
  })
})
