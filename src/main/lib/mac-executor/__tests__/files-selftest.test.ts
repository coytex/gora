import * as fs from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { runFilesSelfTest } from "../files-selftest"

const directories: string[] = []
afterEach(async () => { await Promise.all(directories.splice(0).map(path => fs.rm(path, { recursive: true, force: true }))) })

async function setup() {
  const base = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "gora-selftest-")))
  directories.push(base)
  const data = join(base, "data")
  const trash = join(base, "trash")
  await fs.mkdir(data)
  await fs.mkdir(trash)
  const trashed: string[] = []
  return { base, data, trash, trashed, trashItem: async (path: string) => { trashed.push(path); await fs.rename(path, join(trash, `${trashed.length}`)) } }
}

describe("runFilesSelfTest", () => {
  it("passes on this volume with the real FilesCapability, states the volume facts and removes its scratch folder", async () => {
    const { data, trashItem, trashed } = await setup()
    const report = await runFilesSelfTest({ dataDirectory: data, trashItem })
    expect(report.rows.filter(row => !row.ok)).toEqual([])
    expect(report.failed).toBe(0)
    expect(report.rows.map(row => row.id)).toEqual(expect.arrayContaining([
      "replace0644", "replace0755", "replaceWrongHash", "createOnly", "createCaseVariant", "createNormVariant", "trashMatch", "trashWrongHash",
      "linkOutside", "linkInside", "linkStrict", "confineTo", "caseResolve", "normResolve", "outsideRoot", "bigFile", "modeMask", "hardLink", "tempFiles",
    ]))
    expect(report.facts.length).toBeGreaterThanOrEqual(4)
    expect(report.cleaned).toBe(true)
    // only the scratch folder was ever touched, and it is gone; the files it trashed were its own
    expect(await fs.readdir(join(data, "mac-executor"))).toEqual([])
    expect(await fs.readdir(data)).toEqual(["mac-executor"])
    expect(trashed.every(path => path.includes(`${join(data, "mac-executor")}/selftest-`))).toBe(true)
    expect(report.text.split("\n")[0]).toContain("2")
    expect(report.text).toContain("✓")
    expect(report.text).not.toContain("✗")
  })

  it("on a case-sensitive volume (Linux) the letter-case and normalisation checks are observed facts, not failures", async () => {
    const { data, trashItem } = await setup()
    const report = await runFilesSelfTest({ dataDirectory: data, trashItem })
    for (const id of ["createCaseVariant", "createNormVariant", "caseResolve", "normResolve"]) expect(report.rows.find(row => row.id === id)?.ok, id).toBe(true)
  })

  it("a check that fails is reported with its reason and the others still run; the scratch folder is removed anyway", async () => {
    const { data } = await setup()
    const report = await runFilesSelfTest({ dataDirectory: data, trashItem: async () => { throw new Error("no trash here") } })
    const failed = report.rows.filter(row => !row.ok).map(row => row.id)
    expect(failed).toEqual(["trashMatch"])
    expect(report.rows.length).toBeGreaterThan(10)
    expect(report.text).toContain("✗")
    expect(report.cleaned).toBe(true)
  })

  it("without a Trash the trash checks fail instead of the run", async () => {
    const { data } = await setup()
    const report = await runFilesSelfTest({ dataDirectory: data })
    expect(report.rows.filter(row => !row.ok).map(row => row.id)).toEqual(["trashMatch", "trashWrongHash"])
  })

  it("never writes anywhere but its own scratch folder in the data directory, and reports every check once", async () => {
    const { base, data, trashItem } = await setup()
    await fs.writeFile(join(base, "neighbour.txt"), "mine")
    await fs.writeFile(join(data, "settings.bin"), "mine too")
    const report = await runFilesSelfTest({ dataDirectory: data, trashItem })
    expect(await fs.readFile(join(base, "neighbour.txt"), "utf8")).toBe("mine")
    expect(await fs.readFile(join(data, "settings.bin"), "utf8")).toBe("mine too")
    expect(new Set(report.rows.map(row => row.id)).size).toBe(report.rows.length)
    expect((await fs.readdir(data)).sort()).toEqual(["mac-executor", "settings.bin"])
  })
})
