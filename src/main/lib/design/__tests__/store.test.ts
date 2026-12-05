import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { DESIGN_LIMITS } from "../../../../shared/design"
import { assertLayoutPath, DesignStoreError, deleteDesignFile, readDesignModel, withDesignLock, writeDesignFile } from "../store"
import { brandFixture, canon, cleanupRoots, componentFixture, journeyFixture, screenFixture, tempRoot } from "./helpers"

cleanupRoots()
const design = (root: string, rel = "") => join(root, ".gora/design", rel)
const put = (root: string, rel: string, text: string) => { mkdirSync(join(design(root, rel), ".."), { recursive: true }); writeFileSync(design(root, rel), text) }

describe("round trip", () => {
  it("writes the canonical text and reads the whole model back", async () => {
    const root = tempRoot()
    expect((await readDesignModel(root)).exists).toBe(false)
    await writeDesignFile(root, "brand.json", canon("brand", brandFixture()))
    await writeDesignFile(root, "components/button.json", canon("component", componentFixture()))
    await writeDesignFile(root, "screens/web/orders.list.json", canon("screen", screenFixture()))
    await writeDesignFile(root, "journeys/cancel.json", canon("journey", journeyFixture()))
    await writeDesignFile(root, "design.json", canon("manifest", { version: 1, apps: [{ id: "web", kind: "web" }] }))
    const m = await readDesignModel(root)
    expect(m.exists).toBe(true)
    expect(m.gaps).toEqual([])
    expect(m.brand?.tokens).toHaveLength(3)
    expect(m.components.map((c) => c.key)).toEqual(["component:button"])
    expect(m.screens.map((s) => s.key)).toEqual(["screen:web/orders.list"])
    expect(m.journeys.map((j) => j.key)).toEqual(["journey:cancel"])
    expect(m.manifest?.apps[0]?.id).toBe("web")
    expect(m.files.map((f) => f.path).sort()).toEqual(["brand.json", "components/button.json", "design.json", "journeys/cancel.json", "screens/web/orders.list.json"])
    expect(readFileSync(design(root, "brand.json"), "utf8")).toBe(canon("brand", brandFixture()))
  })

  it("leaves no temporary files and replaces a file in place", async () => {
    const root = tempRoot()
    await writeDesignFile(root, "components/button.json", canon("component", componentFixture()))
    await writeDesignFile(root, "components/button.json", canon("component", { ...componentFixture(), purpose: "Changed" }))
    expect(readdirSync(design(root, "components"))).toEqual(["button.json"])
    expect((await readDesignModel(root)).components[0]?.purpose).toBe("Changed")
  })

  it("deletes a file and reports a missing one", async () => {
    const root = tempRoot()
    await writeDesignFile(root, "components/button.json", canon("component", componentFixture()))
    expect(await deleteDesignFile(root, "components/button.json")).toBe(true)
    expect(await deleteDesignFile(root, "components/button.json")).toBe(false)
    expect((await readDesignModel(root)).components).toEqual([])
  })

  it("serialises concurrent writers of one working copy", async () => {
    const order: number[] = []
    await Promise.all([1, 2, 3].map((n) => withDesignLock("/x", async () => { await new Promise((r) => setTimeout(r, 10 - n * 3)); order.push(n) })))
    expect(order).toEqual([1, 2, 3])
  })
})

describe("gaps: bad hand-edited files never break the graph", () => {
  it("collects invalid JSON with its line, schema errors and key mismatches, and still loads the good files", async () => {
    const root = tempRoot()
    await writeDesignFile(root, "components/button.json", canon("component", componentFixture()))
    put(root, "components/broken.json", '{\n  "key": "component:broken",\n  "purpose": "x",,\n}\n')
    put(root, "components/wrong.json", canon("component", componentFixture("other")))
    put(root, "screens/web/bad.json", JSON.stringify({ ...screenFixture("bad"), route: "orders" }))
    const m = await readDesignModel(root)
    expect(m.components.map((c) => c.key)).toEqual(["component:button"])
    const byPath = Object.fromEntries(m.gaps.map((g) => [g.path, g]))
    expect(byPath["components/broken.json"]?.message).toMatch(/invalid JSON/)
    expect(byPath["components/broken.json"]?.line).toBeGreaterThan(0)
    expect(byPath["components/wrong.json"]?.message).toMatch(/does not match the path/)
    expect(byPath["screens/web/bad.json"]?.message).toMatch(/route/)
    // the bad files are still in `files`: they feed the approval hash as they lie
    expect(m.files.map((f) => f.path)).toContain("components/broken.json")
  })

  it("gaps files outside the layout, bad names, oversize files and symlinked files", async () => {
    const root = tempRoot()
    put(root, "notes.txt", "x")
    put(root, "components/Bad_Name.json", "{}")
    put(root, "components/readme.md", "x")
    put(root, "components/huge.json", JSON.stringify({ key: "component:huge", purpose: "x".repeat(DESIGN_LIMITS.fileBytes), states: [] }))
    const outside = tempRoot()
    writeFileSync(join(outside, "secret.json"), canon("component", componentFixture("secret")))
    symlinkSync(join(outside, "secret.json"), design(root, "components/secret.json"))
    const m = await readDesignModel(root)
    expect(m.components).toEqual([])
    const msgs = Object.fromEntries(m.gaps.map((g) => [g.path, g.message]))
    expect(msgs["notes.txt"]).toMatch(/not part of the design layout/)
    expect(msgs["components/Bad_Name.json"]).toMatch(/does not fit the layout/)
    expect(msgs["components/readme.md"]).toMatch(/not a \.json/)
    expect(msgs["components/huge.json"]).toMatch(/larger than/)
    expect(msgs["components/secret.json"]).toMatch(/symbolic link/)
  })

  it("does not read past the collection limit", async () => {
    const root = tempRoot()
    for (let i = 0; i < 8; i++) put(root, `brand.options/o${i}.json`, "{}")
    const m = await readDesignModel(root)
    expect(m.gaps.filter((g) => /over the limit/.test(g.message))).toHaveLength(8 - DESIGN_LIMITS.brandHistory)
  })
})

describe("safe paths", () => {
  it("refuses traversal, absolute paths and off-layout names", () => {
    for (const bad of ["../outside.json", "components/../../x.json", "/etc/passwd", "C:/x.json", "screens/web/../../../x.json", "components//x.json", "components/Button.json", "random.json", "screens/web.json", ""]) {
      expect(() => assertLayoutPath(bad), bad).toThrow(DesignStoreError)
    }
    expect(assertLayoutPath("screens/web/orders.list.json").key).toBe("screen:web/orders.list")
  })

  it("never writes outside the working copy", async () => {
    const root = tempRoot()
    await expect(writeDesignFile(root, "../escape.json", "{}")).rejects.toMatchObject({ code: "UNSAFE" })
    await expect(writeDesignFile(root, "screens/web/../../../escape.json", "{}")).rejects.toMatchObject({ code: "UNSAFE" })
    await expect(deleteDesignFile(root, "../escape.json")).rejects.toMatchObject({ code: "UNSAFE" })
    expect(existsSync(join(root, "..", "escape.json"))).toBe(false)
  })

  it("refuses a symlinked .gora/design, a symlinked folder and a symlinked target (no escape through links)", async () => {
    const outside = tempRoot()
    // .gora/design itself is a link out
    const a = tempRoot()
    mkdirSync(join(a, ".gora"))
    symlinkSync(outside, design(a))
    await expect(readDesignModel(a)).rejects.toMatchObject({ code: "UNSAFE" })
    await expect(writeDesignFile(a, "components/x.json", canon("component", componentFixture("x")))).rejects.toMatchObject({ code: "UNSAFE" })
    expect(readdirSync(outside)).toEqual([])
    // a folder inside is a link out
    const b = tempRoot()
    mkdirSync(design(b), { recursive: true })
    symlinkSync(outside, design(b, "components"))
    await expect(writeDesignFile(b, "components/x.json", canon("component", componentFixture("x")))).rejects.toMatchObject({ code: "UNSAFE" })
    expect(readdirSync(outside)).toEqual([])
    // the file itself is a link: the write must not follow it
    const c = tempRoot()
    mkdirSync(design(c, "components"), { recursive: true })
    writeFileSync(join(outside, "target.json"), "ORIGINAL")
    symlinkSync(join(outside, "target.json"), design(c, "components/x.json"))
    await expect(writeDesignFile(c, "components/x.json", canon("component", componentFixture("x")))).rejects.toMatchObject({ code: "UNSAFE" })
    await expect(deleteDesignFile(c, "components/x.json")).rejects.toMatchObject({ code: "UNSAFE" })
    expect(readFileSync(join(outside, "target.json"), "utf8")).toBe("ORIGINAL")
  })

  it("refuses a missing or non-folder working copy", async () => {
    await expect(readDesignModel("/definitely/not/here")).rejects.toMatchObject({ code: "ROOT" })
    await expect(writeDesignFile("/definitely/not/here", "design.json", "{}")).rejects.toMatchObject({ code: "ROOT" })
  })
})

describe("limits", () => {
  it("refuses a file over 64 KB and a new file over the collection limit", async () => {
    const root = tempRoot()
    await expect(writeDesignFile(root, "design.json", "x".repeat(DESIGN_LIMITS.fileBytes + 1))).rejects.toMatchObject({ code: "LIMIT" })
    for (const s of ["a", "b", "c", "d", "e"]) await writeDesignFile(root, `brand.options/${s}.json`, "{}")
    const loaded = await readDesignModel(root)
    await expect(writeDesignFile(root, "brand.options/f.json", "{}", loaded)).rejects.toMatchObject({ code: "LIMIT" })
    // replacing an existing one is not a new file
    await writeDesignFile(root, "brand.options/a.json", "{}", loaded)
  })
})
