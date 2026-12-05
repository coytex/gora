import { spawnSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { Readable } from "node:stream"
import { describe, expect, it } from "vitest"
import { tempDir } from "./release-fixture"

// @ts-expect-error plain ESM script with no type declarations
import { judge, scanMarkers } from "../../../../scripts/release/verify-desktop-artifact.mjs"

const marker = (version: string, build: number | string) => `gora-build-marker=${version}+${build}`

describe("verify-desktop-artifact", () => {
  it("finds the marker even when a chunk boundary splits it", async () => {
    const text = `...binary...${marker("0.0.114", 1762900000)}...more`
    const cut = text.indexOf("marker") + 3
    const found = await scanMarkers(Readable.from([Buffer.from(text.slice(0, cut)), Buffer.from(text.slice(cut))]))
    expect(found).toEqual(["0.0.114+1762900000"])
  })
  it("accepts the matching build and refuses a mismatch, a missing marker and a mixed artifact", () => {
    expect(judge(["0.0.114+200"], "0.0.114", "200").ok).toBe(true)
    expect(judge(["0.0.114+200"], "0.0.114", "201").ok).toBe(false)
    expect(judge(["0.0.114+0"], "0.0.114", "200").reason).toMatch(/says 0.0.114\+0, expected 0.0.114\+200/)
    expect(judge([], "0.0.114", "200").ok).toBe(false)
    expect(judge(["0.0.114+200", "0.0.114+199"], "0.0.114", "200").ok).toBe(false)
  })
  it("the command line exits 0 for the right build and 1 for another", async () => {
    const dir = await tempDir("verify")
    const asar = join(dir, "main.bundle")
    writeFileSync(asar, Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(marker("0.0.114", 555)), Buffer.from([255, 0])]))
    const script = join(process.cwd(), "scripts/release/verify-desktop-artifact.mjs")
    const run = (build: string) => spawnSync(process.execPath, [script, "--version", "0.0.114", "--build", build, "--asar", asar], { encoding: "utf8", env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } })
    expect(run("555").status).toBe(0)
    const wrong = run("556")
    expect(wrong.status).toBe(1)
    expect(wrong.stderr).toMatch(/expected 0.0.114\+556/)
    expect(readFileSync(asar).length).toBeGreaterThan(10)
  })
})
