import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { existsSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { fixtureMedia, loadFixtures } from "../../../../../shared/design-canvas/__tests__/fixtures"
import { findBrowser } from "../../../chat-files/screenshot-tool"
import { runAcceptance } from "../acceptance"
import { bindingDoc } from "./doc"

/** Needs a headless Chromium and a folder with react, react-dom, esbuild, @tailwindcss/cli (GORA_CODEGEN_MODULES); skipped otherwise. */
const modules = process.env.GORA_CODEGEN_MODULES ?? "/tmp/cg-app"
const can = !!findBrowser() && existsSync(`${modules}/node_modules/.bin/esbuild`)
const shotsDir = process.env.GORA_CODEGEN_SHOTS
const media = (s: string) => { const u = fixtureMedia(s); return u ? { bytes: Buffer.from(u.split(",")[1]!, "base64"), ext: "png" } : null }

describe.skipIf(!can)("acceptance of generated code", () => {
  it("builds the fixture screens, renders them at the frame size and stays inside 1.5% / 4 px", async () => {
    const doc = loadFixtures().doc
    doc.boards.filter((b) => /^[1-5]:1$/.test(b.header.id)).forEach((b, i) => { b.header.screen = `screen:web/f${i + 1}` })
    const work = "/tmp/cg-work-fixtures"
    rmSync(work, { recursive: true, force: true })
    if (shotsDir) mkdirSync(shotsDir, { recursive: true })
    const rep = await runAcceptance({ doc, workDir: work, modulesFrom: modules, media, onShots: (s) => { if (shotsDir) writeFileSync(`${shotsDir}/${s.screen.replace(/[^a-z0-9]/gi, "_")}-${s.dev}.png`, s.sheet) } })
    expect(rep.screens).toHaveLength(5)
    for (const s of rep.screens) for (const f of s.frames) { expect(f.pixelRatio, s.key).toBeLessThanOrEqual(0.015); expect(f.boxesOver, s.key).toEqual([]) }
    expect(rep.pass).toBe(true)
  }, 280_000)
  it("a screen with components, a bound list and both frames passes, and a broken build fails", async () => {
    const doc = bindingDoc()
    const work = "/tmp/cg-work-binding"
    rmSync(work, { recursive: true, force: true })
    if (shotsDir) mkdirSync(shotsDir, { recursive: true })
    const rep = await runAcceptance({ doc, workDir: work, modulesFrom: modules, onShots: (s) => { if (shotsDir) writeFileSync(`${shotsDir}/binding-${s.dev}.png`, s.sheet) } })
    expect(rep.screens[0]!.frames.map((f) => f.dev)).toEqual(["m390", "web1200"])
    expect(rep.pass, JSON.stringify(rep.screens[0]!.frames.map((f) => [f.pixelRatio, f.boxesOver.slice(0, 3)]))).toBe(true)
    // a frame that changed after the build: the threshold turns red
    const strict = await runAcceptance({ doc, workDir: work, modulesFrom: modules, thresholds: { pixelRatio: -1 } })
    expect(strict.pass).toBe(false)
  }, 280_000)
})
