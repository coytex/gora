import { describe, expect, it } from "vitest"
import { FileRegistry, isJunkName, treeFromRelativePaths, UPLOAD_PATH_PREFIX } from "./registry"

const file = (name: string, relative: string, size = 3) => {
  const f = new File([new Uint8Array(size)], name)
  Object.defineProperty(f, "webkitRelativePath", { value: relative })
  return f
}

describe("FileRegistry", () => {
  it("gives a File one stable fake path and forgets it on release", () => {
    const registry = new FileRegistry()
    const f = new File(["x"], "a b.txt")
    const path = registry.addFile(f)
    expect(path.startsWith(UPLOAD_PATH_PREFIX)).toBe(true)
    expect(path.endsWith("/a b.txt")).toBe(true)
    expect(registry.addFile(f)).toBe(path)
    expect(registry.get(path)).toMatchObject({ kind: "file", name: "a b.txt" })
    registry.release(path)
    expect(registry.get(path)).toBeUndefined()
  })

  it("keeps slashes out of a file name so a path stays one segment deeper than the id", () => {
    const registry = new FileRegistry()
    const path = registry.addFile(new File(["x"], "evil/../name"))
    expect(path.slice(UPLOAD_PATH_PREFIX.length).split("/")).toHaveLength(2)
  })

  it("builds a folder from webkitRelativePath: top name first, junk left out, sorted", async () => {
    const registry = new FileRegistry()
    const path = registry.addPickedFolder([
      file("b.txt", "Photos/2026/b.txt"),
      file("a.txt", "Photos/a.txt"),
      file(".DS_Store", "Photos/.DS_Store"),
      file("._a.txt", "Photos/._a.txt"),
      file("x.js", "Photos/__MACOSX/x.js"),
    ])!
    const entry = registry.get(path)!
    expect(entry).toMatchObject({ kind: "dir", name: "Photos" })
    const tree = await (entry as Extract<typeof entry, { kind: "dir" }>).load()
    expect(tree.files.map((f) => `${f.relativeDir}/${f.name}`)).toEqual(["Photos/2026/b.txt", "Photos/a.txt"])
    expect(tree.emptyDirs).toEqual([])
  })

  it("a folder with nothing in it is an empty directory to create", () => {
    expect(treeFromRelativePaths([file(".DS_Store", "Empty/.DS_Store")], "Empty")).toEqual({ files: [], emptyDirs: ["Empty"] })
  })

  it("a flat pick has no folder", () => {
    expect(new FileRegistry().addPickedFolder([new File(["x"], "a.txt")])).toBeNull()
  })

  it("recognises Finder and Windows leftovers", () => {
    for (const name of [".DS_Store", "Thumbs.db", "desktop.ini", "._x", "__MACOSX"]) expect(isJunkName(name)).toBe(true)
    expect(isJunkName("notes.md")).toBe(false)
  })
})
