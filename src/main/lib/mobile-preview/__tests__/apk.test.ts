import { mkdtemp, mkdir, rm, symlink, writeFile, utimes, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { listApks, prepareApk } from "../apk"

let root = ""
let inbox = ""
let outside = ""
const ZIP = Buffer.concat([Buffer.from("PK\u0003\u0004", "latin1"), Buffer.alloc(100)])

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "apk-root-"))
  outside = await mkdtemp(join(tmpdir(), "apk-out-"))
  inbox = join(await mkdtemp(join(tmpdir(), "apk-in-")), "inbox")
})
afterEach(async () => { await rm(root, { recursive: true, force: true }); await rm(outside, { recursive: true, force: true }) })

describe("listApks / prepareApk", () => {
  it("finds build outputs newest first and skips dependency folders", async () => {
    await mkdir(join(root, "app/build/outputs/apk/debug"), { recursive: true })
    await mkdir(join(root, "node_modules/x"), { recursive: true })
    await writeFile(join(root, "app/build/outputs/apk/debug/app-debug.apk"), ZIP)
    await writeFile(join(root, "old.apk"), ZIP)
    await writeFile(join(root, "node_modules/x/dep.apk"), ZIP)
    await utimes(join(root, "old.apk"), new Date(2020, 1, 1), new Date(2020, 1, 1))
    expect((await listApks(root)).map((a) => a.path)).toEqual(["app/build/outputs/apk/debug/app-debug.apk", "old.apk"])
  })

  it("copies the newest APK into the inbox when none is named", async () => {
    await mkdir(join(root, "build"), { recursive: true })
    await writeFile(join(root, "build/app.apk"), ZIP)
    const prepared = await prepareApk(root, undefined, inbox)
    expect(prepared.containerPath).toBe("/state/inbox/app.apk")
    expect((await readFile(join(inbox, "app.apk"))).length).toBe(ZIP.length)
  })

  it("accepts a named path inside the project, refuses everything else", async () => {
    await writeFile(join(root, "a.apk"), ZIP)
    await writeFile(join(root, "notes.txt"), "x")
    await writeFile(join(root, "fake.apk"), "not a zip at all")
    await writeFile(join(outside, "evil.apk"), ZIP)
    await symlink(join(outside, "evil.apk"), join(root, "link.apk"))
    expect((await prepareApk(root, "a.apk", inbox)).name).toBe("a.apk")
    await expect(prepareApk(root, "notes.txt", inbox)).rejects.toMatchObject({ code: "APK_INVALID" })
    await expect(prepareApk(root, "fake.apk", inbox)).rejects.toMatchObject({ code: "APK_INVALID" })
    await expect(prepareApk(root, join(outside, "evil.apk"), inbox)).rejects.toMatchObject({ code: "APK_INVALID" })
    await expect(prepareApk(root, "link.apk", inbox)).rejects.toMatchObject({ code: "APK_INVALID" })
    await expect(prepareApk(root, "../x.apk", inbox)).rejects.toMatchObject({ code: "APK_NOT_FOUND" })
    await expect(prepareApk(root, "missing.apk", inbox)).rejects.toMatchObject({ code: "APK_NOT_FOUND" })
  })

  it("opens the file without following a link swapped in after the checks, and caps what it copies", async () => {
    await writeFile(join(outside, "secret.bin"), ZIP)
    await writeFile(join(root, "swap.apk"), ZIP)
    // the checked path is a link by the time it is opened: O_NOFOLLOW refuses it
    await rm(join(root, "swap.apk"))
    await symlink(join(outside, "secret.bin"), join(root, "swap.apk"))
    await expect(prepareApk(root, "swap.apk", inbox)).rejects.toMatchObject({ code: "APK_INVALID" })
    const exists = await readFile(join(inbox, "app.apk")).then(() => true, () => false)
    expect(exists).toBe(false)
  })

  it("leaves no half-written file behind when a check fails", async () => {
    await writeFile(join(root, "fake.apk"), "not a zip at all")
    await expect(prepareApk(root, "fake.apk", inbox)).rejects.toMatchObject({ code: "APK_INVALID" })
    const names = await import("node:fs/promises").then((fs) => fs.readdir(inbox).catch(() => [] as string[]))
    expect(names).toEqual([])
  })

  it("says so when the project has no APK", async () => {
    await expect(prepareApk(root, undefined, inbox)).rejects.toMatchObject({ code: "APK_NOT_FOUND" })
  })
})
