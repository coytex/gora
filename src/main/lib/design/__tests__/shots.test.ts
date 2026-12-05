/** attach_shot: path containment, image validation, the asset copy, caps, replacement, vanished files, and the map thumbnail. */
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { AssetStore, createMemoryAssetRepository } from "../../assets/service"
import { memoryKv, type MemoryKv } from "../../structure/__tests__/memory-kv"
import { PIPELINE_LIMITS } from "../../../../shared/design-pipeline"
import { attachShot, dropShots, liveShots, loadShots, resolveShotPath, ShotError, sniffImage, thumbnailsFor, type ShotAssets, type ShotDeps } from "../shots"

const SCREEN = "screen:web/orders.list"
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("fake png body")])
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("fake jpeg body")])
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.from([1, 2, 3, 4]), Buffer.from("WEBPVP8 ")])

let dir: string
let kv: MemoryKv
let store: AssetStore
let deps: ShotDeps
let n = 0
const previewDir = (chat = "chat-1") => join(dir, "preview", chat)

function shotFile(bytes: Buffer = PNG, chat = "chat-1", name = `shot-${++n}.png`): string {
  mkdirSync(previewDir(chat), { recursive: true })
  const path = join(previewDir(chat), name)
  writeFileSync(path, bytes)
  return path
}

const input = (path: string, over: Record<string, unknown> = {}) => ({
  projectId: "p1", chatId: "chat-1", screen: SCREEN, declaredStates: ["ready", "loading"], state: "ready", viewport: "desktop" as const, theme: "light" as const, path, ...over,
})

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "design-shots-"))
  kv = memoryKv()
  store = new AssetStore({ roots: () => ({ assets: join(dir, "assets"), staging: join(dir, "staging") }), repo: createMemoryAssetRepository() })
  let t = 1_000
  deps = { sqlite: kv, now: () => ++t, assets: () => store, previewRoots: () => [join(dir, "preview")] }
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const code = async (run: Promise<unknown>): Promise<string> => {
  try {
    await run
  } catch (error) {
    return error instanceof ShotError ? error.code : `other:${String(error)}`
  }
  return "none"
}

describe("which file a shot may come from", () => {
  it("accepts a file inside this chat's preview folder", async () => {
    const path = shotFile()
    expect(await resolveShotPath(path, "chat-1", [join(dir, "preview")])).toContain("chat-1")
  })

  it("refuses a relative path, a missing file, another chat's file, a file outside preview and a traversal", async () => {
    const own = shotFile()
    const other = shotFile(PNG, "chat-2")
    const outside = join(dir, "elsewhere.png")
    writeFileSync(outside, PNG)
    const roots = [join(dir, "preview")]
    expect(await code(resolveShotPath("shot.png", "chat-1", roots))).toBe("path")
    expect(await code(resolveShotPath(join(previewDir(), "nope.png"), "chat-1", roots))).toBe("path")
    expect(await code(resolveShotPath(other, "chat-1", roots))).toBe("path")
    expect(await code(resolveShotPath(outside, "chat-1", roots))).toBe("path")
    expect(await code(resolveShotPath(`${previewDir()}/../chat-2/${other.split("/").pop()}`, "chat-1", roots))).toBe("path")
    expect(await code(resolveShotPath("/etc/passwd", "chat-1", roots))).toBe("path")
    expect(await code(resolveShotPath(`${own}\0`, "chat-1", roots))).toBe("path")
    expect(await code(resolveShotPath("", "chat-1", roots))).toBe("path")
  })

  it("refuses a symbolic link, even one that points inside the same folder", async () => {
    const real = shotFile()
    const link = join(previewDir(), "link.png")
    symlinkSync(real, link)
    expect(await code(resolveShotPath(link, "chat-1", [join(dir, "preview")]))).toBe("path")
    const secret = join(dir, "secret.png")
    writeFileSync(secret, PNG)
    const out = join(previewDir(), "out.png")
    symlinkSync(secret, out)
    expect(await code(resolveShotPath(out, "chat-1", [join(dir, "preview")]))).toBe("path")
  })

  it("maps a chat id with odd characters to the folder the preview store writes", async () => {
    const path = shotFile(PNG, "a_b_c")
    expect(await resolveShotPath(path, "a/b\\c", [join(dir, "preview")])).toContain("a_b_c")
  })

  it("a symlinked preview folder cannot be used to reach another chat's files", async () => {
    const other = shotFile(PNG, "chat-2")
    rmSync(previewDir(), { recursive: true, force: true })
    symlinkSync(join(dir, "preview", "chat-2"), previewDir())
    // chat-1's folder is now a link to chat-2's: it is not a real folder of chat-1, so neither path reaches chat-2's file
    expect(await code(resolveShotPath(other, "chat-1", [join(dir, "preview")]))).toBe("path")
    expect(await code(resolveShotPath(join(previewDir(), other.split("/").pop()!), "chat-1", [join(dir, "preview")]))).toBe("path")
  })
})

describe("what counts as a picture", () => {
  it("reads the type from the first bytes, not from the name", () => {
    expect(sniffImage(PNG)).toMatchObject({ mime: "image/png", ext: "png" })
    expect(sniffImage(JPEG)).toMatchObject({ mime: "image/jpeg", ext: "jpg" })
    expect(sniffImage(WEBP)).toMatchObject({ mime: "image/webp", ext: "webp" })
    expect(sniffImage(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBeNull()
    expect(sniffImage(Buffer.from("#!/bin/sh\necho hi"))).toBeNull()
    expect(sniffImage(Buffer.alloc(0))).toBeNull()
  })

  it("refuses a text file named .png, an empty file and a file over the size limit", async () => {
    expect(await code(attachShot(input(shotFile(Buffer.from("not an image at all"), "chat-1", "fake.png")), deps))).toBe("type")
    expect(await code(attachShot(input(shotFile(Buffer.alloc(0))), deps))).toBe("size")
    const big = Buffer.concat([PNG, Buffer.alloc(PIPELINE_LIMITS.shotBytes)])
    expect(await code(attachShot(input(shotFile(big)), deps))).toBe("size")
    expect(loadShots("p1", kv)).toEqual([])
  })

  it("refuses an unknown state, window or theme before touching the file", async () => {
    const path = shotFile()
    expect(await code(attachShot(input(path, { state: "weird" }), deps))).toBe("state")
    expect(await code(attachShot(input(path, { state: "Not A Slug" }), deps))).toBe("state")
    expect(await code(attachShot(input(path, { viewport: "watch" }), deps))).toBe("state")
    expect(await code(attachShot(input(path, { theme: "sepia" }), deps))).toBe("state")
    // a state the screen declares itself is fine
    expect(await code(attachShot(input(path, { state: "skeleton", declaredStates: ["ready", "skeleton"] }), deps))).toBe("none")
  })
})

describe("attaching", () => {
  it("copies the picture into the asset store and records one reference per state, window and theme", async () => {
    const path = shotFile(PNG)
    const res = await attachShot(input(path), deps)
    expect(res.shot).toMatchObject({ screen: SCREEN, state: "ready", viewport: "desktop", theme: "light", mime: "image/png", bytes: PNG.length, by: "chat-1" })
    expect(res.shot.id).toMatch(/^shot-[a-f0-9]+$/)
    const file = store.resolveFile(res.shot.assetId)
    expect(file).not.toBeNull()
    // the preview folder keeps only the last 20 shots: the attached picture is a copy that outlives the original
    rmSync(path)
    expect(store.resolveFile(res.shot.assetId)).not.toBeNull()
    expect(store.get(res.shot.assetId)).toMatchObject({ kind: "design-shot", ownerType: "project", ownerId: "p1" })
    expect(loadShots("p1", kv)).toHaveLength(1)
    expect(res.screenShots).toBe(1)
  })

  it("a second shot of the same slot replaces the first and deletes its picture; another slot is kept next to it", async () => {
    const first = await attachShot(input(shotFile(PNG)), deps)
    const second = await attachShot(input(shotFile(JPEG)), deps)
    expect(second.replaced?.id).toBe(first.shot.id)
    expect(store.resolveFile(first.shot.assetId)).toBeNull()
    expect(store.resolveFile(second.shot.assetId)).not.toBeNull()
    const phone = await attachShot(input(shotFile(PNG), { viewport: "phone" }), deps)
    const dark = await attachShot(input(shotFile(PNG), { theme: "dark" }), deps)
    expect(loadShots("p1", kv).map((s) => s.id).sort()).toEqual([second.shot.id, phone.shot.id, dark.shot.id].sort())
  })

  it("caps the pictures per screen: the oldest of that screen go, with their files, and other screens are untouched", async () => {
    const other = await attachShot(input(shotFile(PNG), { screen: "screen:web/orders.new" }), deps)
    const ids: string[] = []
    const states = ["ready", "loading", "empty", "error", "edge"]
    const windows = ["phone", "tablet", "desktop"] as const
    const themes = ["light", "dark"] as const
    // 30 distinct slots, then a custom state for the 31st..37th: past 36 the oldest is evicted
    for (const s of states) for (const v of windows) for (const t of themes) ids.push((await attachShot(input(shotFile(PNG), { state: s, viewport: v, theme: t }), deps)).shot.id)
    for (let i = 0; i < PIPELINE_LIMITS.shotsPerScreen - 30 + 2; i++) {
      ids.push((await attachShot(input(shotFile(PNG), { state: `extra-${i}`, declaredStates: [`extra-${i}`] }), deps)).shot.id)
    }
    const kept = loadShots("p1", kv).filter((s) => s.screen === SCREEN)
    expect(kept).toHaveLength(PIPELINE_LIMITS.shotsPerScreen)
    expect(kept.map((s) => s.id)).not.toContain(ids[0])
    expect(kept.map((s) => s.id)).toContain(ids[ids.length - 1])
    expect(loadShots("p1", kv).some((s) => s.id === other.shot.id)).toBe(true)
  })

  it("drops references whose picture vanished, and keeps the rest", async () => {
    const a = await attachShot(input(shotFile(PNG)), deps)
    const b = await attachShot(input(shotFile(PNG), { state: "loading" }), deps)
    store.remove(a.shot.assetId)
    expect(liveShots("p1", deps).map((s) => s.id)).toEqual([b.shot.id])
    // the cleanup is stored: the reference is gone from the profile too
    expect(loadShots("p1", kv).map((s) => s.id)).toEqual([b.shot.id])
  })

  it("keeps every reference when the asset store cannot be reached (nothing is dropped on a guess)", async () => {
    await attachShot(input(shotFile(PNG)), deps)
    const broken: ShotAssets = { createFromBufferSync: () => { throw new Error("x") }, resolveFile: () => { throw new Error("db closed") }, remove: () => false }
    expect(liveShots("p1", { ...deps, assets: () => broken })).toHaveLength(1)
    expect(liveShots("p1", { ...deps, assets: () => { throw new Error("no store") } })).toHaveLength(1)
  })

  it("answers with a storage error and leaves nothing behind when the store fails", async () => {
    const failing: ShotAssets = { createFromBufferSync: () => { throw new Error("disk full") }, resolveFile: () => null, remove: () => false }
    expect(await code(attachShot(input(shotFile(PNG)), { ...deps, assets: () => failing }))).toBe("storage")
    expect(loadShots("p1", kv)).toEqual([])
  })

  it("dropShots removes the references and the pictures of removed screens", async () => {
    const a = await attachShot(input(shotFile(PNG)), deps)
    const keep = await attachShot(input(shotFile(PNG), { screen: "screen:web/orders.new" }), deps)
    expect(dropShots("p1", [SCREEN], deps)).toBe(1)
    expect(store.resolveFile(a.shot.assetId)).toBeNull()
    expect(loadShots("p1", kv).map((s) => s.id)).toEqual([keep.shot.id])
  })

  it("a damaged stored value reads as no shots, never as an error", () => {
    kv.data.set("design.shots.v1:p1", "{not json")
    expect(loadShots("p1", kv)).toEqual([])
    kv.data.set("design.shots.v1:p1", JSON.stringify({ shots: [{ screen: SCREEN, state: "ready" }, 5, null] }))
    expect(loadShots("p1", kv)).toEqual([])
  })
})

describe("the thumbnail the Screens map shows", () => {
  it("is the ready state on the widest window in the light theme, as a gora-asset address", async () => {
    await attachShot(input(shotFile(PNG), { state: "loading", viewport: "desktop" }), deps)
    await attachShot(input(shotFile(PNG), { state: "ready", viewport: "phone" }), deps)
    const best = await attachShot(input(shotFile(PNG), { state: "ready", viewport: "desktop", theme: "light" }), deps)
    await attachShot(input(shotFile(PNG), { state: "ready", viewport: "desktop", theme: "dark" }), deps)
    expect(thumbnailsFor("p1", deps).get(SCREEN)).toBe(`gora-asset://${best.shot.assetId}`)
    expect(thumbnailsFor("p1", deps).get("screen:web/none")).toBeUndefined()
  })

  it("the stored picture is served through the asset store, confined to its root", async () => {
    const res = await attachShot(input(shotFile(PNG)), deps)
    const file = store.resolveFile(res.shot.assetId)!
    expect(file.path.startsWith(join(dir, "assets"))).toBe(true)
    expect(existsSync(file.path)).toBe(true)
  })
})
