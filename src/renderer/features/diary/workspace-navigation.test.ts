import { expect, it, vi } from "vitest"
import { closestTabAfterClose, resolveWorkspaceDestination, folderAncestorIds, tabCloseTargets, tabsAfterClose, createTabCloseBatch } from "./workspace-navigation"
const folders = [{ id: "music", spaceId: "songs", parentId: null }, { id: "lyrics", spaceId: "songs", parentId: "music" }]
it("creates inside the selected folder's space while browsing all documents", () => {
  expect(resolveWorkspaceDestination({ spaceId: "*", folderId: "lyrics", folders })).toEqual({ spaceId: "songs", folderId: "lyrics" })
})
it("uses a concrete space and refuses an unrelated stale folder", () => {
  expect(resolveWorkspaceDestination({ spaceId: "notes", folderId: "lyrics", folders })).toEqual({ spaceId: "notes", folderId: null })
})
it("falls back to the default space without a valid selection", () => {
  expect(resolveWorkspaceDestination({ spaceId: "*", folderId: "gone", folders })).toEqual({ spaceId: "diary-default", folderId: null })
})
it("selects the adjacent right tab, then the left, when closing the active tab", () => {
  expect(closestTabAfterClose(["a", "b", "c"], "b", "b")).toBe("c")
  expect(closestTabAfterClose(["a", "b", "c"], "c", "c")).toBe("b")
  expect(closestTabAfterClose(["a"], "a", "a")).toBeNull()
})
it("keeps the active tab when another tab is closed", () => {
  expect(closestTabAfterClose(["a", "b", "c"], "a", "b")).toBe("b")
})
it("finds folder ancestors and terminates for orphaned or cyclic legacy trees", () => {
  expect(folderAncestorIds(folders, "lyrics")).toEqual(["music"])
  expect(folderAncestorIds([{ id: "a", spaceId: "s", parentId: "b" }, { id: "b", spaceId: "s", parentId: "a" }], "a")).toEqual(["b"])
  expect(folderAncestorIds(folders, "missing")).toEqual([])
})

it("selects deterministic close/others/right/all targets", () => {
  const tabs = ["a", "b", "c", "d"]
  expect(tabCloseTargets(tabs, "b", "close")).toEqual(["b"])
  expect(tabCloseTargets(tabs, "b", "others")).toEqual(["a", "c", "d"])
  expect(tabCloseTargets(tabs, "b", "right")).toEqual(["c", "d"])
  expect(tabCloseTargets(tabs, null, "all")).toEqual(tabs)
  expect(tabCloseTargets(tabs, "missing", "right")).toEqual([])
})

it("keeps active tabs or chooses the nearest surviving right/left neighbor after a batch", () => {
  expect(tabsAfterClose(["a", "b", "c", "d"], ["b", "c"], "b")).toEqual({tabs:["a", "d"],activeId:"d"})
  expect(tabsAfterClose(["a", "b", "c"], ["b", "c"], "c")).toEqual({tabs:["a"],activeId:"a"})
  expect(tabsAfterClose(["a", "b", "c"], ["a", "c"], "b").activeId).toBe("b")
  expect(tabsAfterClose(["a"], ["a"], "a")).toEqual({tabs:[],activeId:null})
  expect(tabsAfterClose(["a", "b"], ["a"], null).activeId).toBeNull()
})

it("waits for every successful controller flush before committing a batch", async () => {
  const batch=createTabCloseBatch(),commit=vi.fn()
  let first!:()=>void,second!:()=>void
  const flush=vi.fn((id:string)=>new Promise<void>(resolve=>{if(id==="a")first=resolve;else second=resolve}))
  const pending=batch.run(["a", "b", "a"],flush,commit)
  expect(batch.pending).toBe(true)
  expect(flush).toHaveBeenCalledTimes(2)
  first();await Promise.resolve();expect(commit).not.toHaveBeenCalled()
  second();await pending
  expect(commit).toHaveBeenCalledExactlyOnceWith(["a", "b"])
  expect(batch.pending).toBe(false)
})

it("retains every tab on a failed flush and waits for other pending saves", async () => {
  const batch=createTabCloseBatch(),commit=vi.fn()
  let finish!:()=>void
  const pending=batch.run(["a", "b"],id=>id==="a"?Promise.reject(new Error("offline")):new Promise<void>(resolve=>{finish=resolve}),commit)
  const assertion=expect(pending).rejects.toThrow("offline")
  await Promise.resolve();expect(batch.pending).toBe(true)
  finish();await assertion
  expect(commit).not.toHaveBeenCalled()
  expect(batch.pending).toBe(false)
})

it("coalesces double clicks and competing batches until the current close completes", async () => {
  const batch=createTabCloseBatch(),commit=vi.fn()
  let finish!:()=>void
  const flush=vi.fn(()=>new Promise<void>(resolve=>{finish=resolve}))
  const first=batch.run(["a"],flush,commit)
  const duplicate=batch.run(["a", "b"],flush,commit)
  expect(duplicate).toBe(first)
  expect(flush).toHaveBeenCalledTimes(1)
  finish();await first
  expect(commit).toHaveBeenCalledExactlyOnceWith(["a"])
})

it("flushes again if another requested document became dirty while its sibling was saving", async () => {
  const batch=createTabCloseBatch(),commit=vi.fn()
  let finishSibling!:()=>void
  let dirty=false
  let calls=0
  const flush=vi.fn((id:string)=>{
    if(id==="a"){calls++;dirty=false;return Promise.resolve()}
    return calls===1?new Promise<void>(resolve=>{finishSibling=resolve}):Promise.resolve()
  })
  const pending=batch.run(["a","b"],flush,commit,id=>id==="a"&&dirty)
  await Promise.resolve();dirty=true;finishSibling();await pending
  expect(calls).toBe(2)
  expect(commit).toHaveBeenCalledOnce()
})
