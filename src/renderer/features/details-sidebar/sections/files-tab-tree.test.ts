import { describe, expect, it } from "vitest"
import { buildLazyTree, dirsToList, treeListingState, type DirEntry } from "./files-tree-lazy"

const dir = (...rows: Array<[string, "file" | "folder"]>): DirEntry[] =>
  rows.map(([path, type]) => ({ name: path.split("/").pop()!, path, type }))

describe("lazy file tree", () => {
  it("shows every folder of the first listing, with no children until the folder is listed", () => {
    const listed = new Map([["", dir(["audits", "folder"], ["src", "folder"], ["a.txt", "file"])]])
    const tree = buildLazyTree(listed)
    expect(tree.map((n) => `${n.type}:${n.path}`)).toEqual(["folder:audits", "folder:src", "file:a.txt"])
    expect(tree[0]!.children).toEqual([])
    expect(tree[2]!.children).toBeUndefined()
  })

  it("fills a folder once its level is listed", () => {
    const listed = new Map([
      ["", dir(["src", "folder"])],
      ["src", dir(["src/app", "folder"], ["src/x.ts", "file"])],
    ])
    expect(buildLazyTree(listed)[0]!.children!.map((n) => n.path)).toEqual(["src/app", "src/x.ts"])
  })

  it("asks only for expanded folders reached through listed levels", () => {
    const listed = new Map([["", dir(["src", "folder"], ["lib", "folder"])], ["src", dir(["src/app", "folder"])]])
    const wanted = dirsToList(listed, new Set(["src", "src/app", "gone/deep", "lib"]))
    expect(wanted).toEqual(["", "src", "lib", "src/app"])
  })

  it("never asks for more than 300 levels", () => {
    const folders = Array.from({ length: 500 }, (_, i) => `d${i}`)
    const listed = new Map([["", dir(...folders.map((f) => [f, "folder"] as [string, "folder"]))]])
    expect(dirsToList(listed, new Set(folders)).length).toBe(300)
  })
})

describe("tree listing state", () => {
  it("is loading until the root is listed, then empty for a folder with nothing in it", () => {
    expect(treeListingState(new Map(), false)).toBe("loading")
    expect(treeListingState(new Map([["", []]]), false)).toBe("empty")
  })
  it("is ready once the root has entries, and failed only when the root could not be read", () => {
    expect(treeListingState(new Map([["", dir(["a.txt", "file"])]]), false)).toBe("ready")
    expect(treeListingState(new Map(), true)).toBe("failed")
  })
})
