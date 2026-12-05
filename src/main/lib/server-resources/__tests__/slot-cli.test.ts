import { mkdtempSync, readFileSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { installSlotShim, parseRunArgs, runSlotCommand } from "../slot-cli"
import type { SlotDeps } from "../slots"

const deps = (): SlotDeps => ({
  dir: mkdtempSync(join(tmpdir(), "slotcli-")),
  now: Date.now,
  resources: () => ({ memory: { totalMb: 100_000, availableMb: 80_000, usedMb: 1, limitMb: 100_000, oomKills: 0 }, cpu: { cores: 32, load1: 1 } }),
  alive: () => true,
  limits: () => ({ maxSlots: 2, reserveMb: 4000, loadFactor: 1.5 }),
})
const io = () => {
  const lines: string[] = []
  return { lines, io: { out: (line: string) => lines.push(line), err: (line: string) => lines.push(line), sleep: async () => {} } }
}

describe("gora-slot", () => {
  it("parses run arguments", () => {
    expect(parseRunArgs(["--mem", "6g", "--label", "e2e", "--", "npm", "test"])).toEqual({ memMb: 6144, label: "e2e", timeoutSec: 0, command: ["npm", "test"] })
    expect(typeof parseRunArgs(["--mem", "x", "--", "a"])).toBe("string")
    expect(typeof parseRunArgs(["--mem", "1g"])).toBe("string")
  })
  it("runs a command under a slot and returns its exit code, releasing the slot", async () => {
    const d = deps()
    const { io: stub } = io()
    expect(await runSlotCommand(["run", "--", process.execPath, "-e", "process.exit(3)"], stub, d)).toBe(3)
    const { lines, io: out } = io()
    await runSlotCommand(["status"], out, d)
    expect(lines.join("\n")).toMatch(/slots: 0\/2 held, 0 waiting/)
  })
  it("rejects bad usage", async () => {
    const { io: stub } = io()
    expect(await runSlotCommand(["run", "--mem"], stub, deps())).toBe(64)
  })
  it("writes an executable shim", () => {
    const dir = join(mkdtempSync(join(tmpdir(), "shim-")), "gora-bin")
    expect(installSlotShim(dir, "/opt/gora/server.cjs", "/usr/bin/node")).toBe(true)
    expect(readFileSync(join(dir, "gora-slot"), "utf8")).toContain('exec "/usr/bin/node" "/opt/gora/server.cjs" slot "$@"')
    expect(statSync(join(dir, "gora-slot")).mode & 0o111).toBeTruthy()
  })
})
