import { describe, expect, it } from "vitest"
import {
  EMPTY_SELECTION,
  branchLine,
  commitButtonState,
  getDisplayPath,
  getFileStatus,
  pickSelectedFile,
  reconcileSelection,
  selectedPathsOf,
  selectionLabel,
  toggleAll,
  toggleSelected,
  discardDialogText,
  discardTargets,
  highlightRange,
  reconcileHighlight,
  splitDiscard,
  steppedPath,
  toggleViewed,
} from "./changes-model"

const file = (over: Partial<Parameters<typeof getFileStatus>[0]> = {}) => ({
  key: "k",
  oldPath: "a.ts",
  newPath: "a.ts",
  ...over,
})

describe("paths and status", () => {
  it("shows the old path of a deleted file", () => {
    expect(getDisplayPath({ oldPath: "gone.ts", newPath: "/dev/null" })).toBe("gone.ts")
    expect(getDisplayPath({ oldPath: "/dev/null", newPath: "new.ts" })).toBe("new.ts")
  })

  it("tells added, deleted, renamed and modified apart", () => {
    expect(getFileStatus(file({ isNewFile: true }))).toBe("added")
    expect(getFileStatus(file({ isDeletedFile: true }))).toBe("deleted")
    expect(getFileStatus(file({ oldPath: "a.ts", newPath: "b.ts" }))).toBe("renamed")
    expect(getFileStatus(file())).toBe("modified")
    expect(getFileStatus(file({ oldPath: "/dev/null", newPath: "b.ts" }))).toBe("modified")
  })
})

describe("commit selection", () => {
  it("selects everything when the list first arrives", () => {
    const next = reconcileSelection(EMPTY_SELECTION, ["a", "b"])
    expect([...next.selected]).toEqual(["a", "b"])
  })

  it("selects a file that appears later and keeps the ones the owner unchecked", () => {
    let selection = reconcileSelection(EMPTY_SELECTION, ["a", "b"])
    selection = toggleSelected(selection, "b")
    selection = reconcileSelection(selection, ["a", "b", "c"])
    expect([...selection.selected].sort()).toEqual(["a", "c"])
  })

  it("forgets files that left the list", () => {
    const selection = reconcileSelection(reconcileSelection(EMPTY_SELECTION, ["a", "b"]), ["b"])
    expect([...selection.selected]).toEqual(["b"])
  })

  it("an empty list resets, so the next list is selected whole again", () => {
    let selection = reconcileSelection(EMPTY_SELECTION, ["a"])
    selection = toggleSelected(selection, "a")
    selection = reconcileSelection(selection, [])
    expect(selection).toBe(EMPTY_SELECTION)
    expect([...reconcileSelection(selection, ["z"]).selected]).toEqual(["z"])
  })

  it("an empty list on an empty selection changes nothing", () => {
    expect(reconcileSelection(EMPTY_SELECTION, [])).toBe(EMPTY_SELECTION)
  })

  it("toggleAll clears when all are selected and selects all otherwise", () => {
    const paths = ["a", "b", "c"]
    const all = reconcileSelection(EMPTY_SELECTION, paths)
    expect(toggleAll(all, paths).selected.size).toBe(0)
    expect(toggleAll(toggleSelected(all, "a"), paths).selected.size).toBe(3)
  })

  it("selectedPathsOf keeps list order", () => {
    const selection = { selected: new Set(["c", "a"]), known: new Set(["a", "b", "c"]) }
    expect(selectedPathsOf(selection, ["a", "b", "c"])).toEqual(["a", "c"])
  })

  it("writes the selection counter in Russian", () => {
    expect(selectionLabel(3, 3)).toBe("Выбраны все 3")
    expect(selectionLabel(1, 1)).toBe("")
    expect(selectionLabel(0, 4)).toBe("Ничего не выбрано")
    expect(selectionLabel(2, 4)).toBe("Выбрано 2 из 4 файлов")
    expect(selectionLabel(1, 2)).toBe("Выбрано 1 из 2 файлов")
    expect(selectionLabel(1, 21)).toBe("Выбрано 1 из 21 файла")
    expect(selectionLabel(0, 0)).toBe("")
  })
})

describe("pickSelectedFile", () => {
  it("keeps the selected file when it is still listed", () => {
    expect(pickSelectedFile(["a", "b"], "b")).toBe("b")
  })
  it("falls back to the first file, or to nothing", () => {
    expect(pickSelectedFile(["a", "b"], "gone")).toBe("a")
    expect(pickSelectedFile(["a", "b"], null)).toBe("a")
    expect(pickSelectedFile([], "a")).toBeNull()
  })
})

describe("commit buttons", () => {
  const base = { selectedCount: 2, isBusy: false, syncKind: "push" as const, messageEmpty: false }

  it("both work with a selection", () => {
    const state = commitButtonState(base)
    expect(state.commit.disabled).toBe(false)
    expect(state.commitAndPush.disabled).toBe(false)
  })

  it("neither works without a selection", () => {
    const state = commitButtonState({ ...base, selectedCount: 0 })
    expect(state.commit).toEqual({ disabled: true, hint: "Нет выбранных файлов" })
    expect(state.commitAndPush.disabled).toBe(true)
  })

  it("push waits while the remote is ahead or the status is loading, commit does not", () => {
    for (const syncKind of ["pull", "loading"] as const) {
      const state = commitButtonState({ ...base, syncKind })
      expect(state.commit.disabled).toBe(false)
      expect(state.commitAndPush.disabled).toBe(true)
      expect(state.commitAndPush.hint).toBeTruthy()
    }
  })

  it("an unpublished branch can still be pushed (it gets published)", () => {
    expect(commitButtonState({ ...base, syncKind: "publish" }).commitAndPush.disabled).toBe(false)
  })

  it("everything waits while a commit runs", () => {
    const state = commitButtonState({ ...base, isBusy: true })
    expect(state.commit.disabled).toBe(true)
    expect(state.commitAndPush.disabled).toBe(true)
  })

  it("an empty message gets the hint that the agent writes it", () => {
    expect(commitButtonState({ ...base, messageEmpty: true }).commit.hint).toBe("Описание напишет агент")
    expect(commitButtonState(base).commit.hint).toBeNull()
  })
})

describe("branchLine", () => {
  it("shows ↑ and ↓ only when there is something to push or pull", () => {
    expect(branchLine({ branch: "main", pushCount: 2, pullCount: 0, hasUpstream: true, worktreePath: "/w/gora/wt-12" })).toEqual({
      branch: "main",
      up: "↑2",
      down: null,
      unpublished: false,
      folder: "wt-12",
    })
    expect(branchLine({ branch: "main", pushCount: 0, pullCount: 3, worktreePath: "/w/x/" }).down).toBe("↓3")
  })

  it("a branch without upstream is unpublished and has no counters", () => {
    const line = branchLine({ branch: "feat/dock", pushCount: 4, pullCount: 1, hasUpstream: false, worktreePath: "/w/a" })
    expect(line).toMatchObject({ unpublished: true, up: null, down: null })
  })

  it("names a missing branch", () => {
    expect(branchLine({ branch: "", worktreePath: "/w/a" }).branch).toBe("Нет ветки")
  })
})

describe("list navigation, highlight and discard", () => {
  const paths = ["a", "b", "c", "d"]
  it("steppedPath moves by one and stops at the ends", () => {
    expect(steppedPath(paths, "b", 1)).toBe("c")
    expect(steppedPath(paths, "a", -1)).toBe("a")
    expect(steppedPath(paths, "d", 1)).toBe("d")
    expect(steppedPath(paths, null, 1)).toBe("a")
    expect(steppedPath([], "a", 1)).toBeNull()
  })

  it("highlightRange goes from the shown file to the clicked one, both ways", () => {
    expect([...highlightRange(paths, "b", "d")]).toEqual(["b", "c", "d"])
    expect([...highlightRange(paths, "d", "b")]).toEqual(["b", "c", "d"])
    expect([...highlightRange(paths, null, "c")]).toEqual(["c"])
    expect(highlightRange(paths, "a", "zz").size).toBe(0)
  })

  it("reconcileHighlight drops paths that left the list and keeps identity otherwise", () => {
    const h = new Set(["a", "b"])
    expect(reconcileHighlight(h, paths)).toBe(h)
    expect([...reconcileHighlight(h, ["b"])]).toEqual(["b"])
  })

  it("discardTargets: the range when the row is in it, else the row; new files are deleted", () => {
    const files = [
      { key: "a", oldPath: "a", newPath: "a" },
      { key: "b", oldPath: "/dev/null", newPath: "b", isNewFile: true },
      { key: "c", oldPath: "c", newPath: "c" },
    ]
    const range = new Set(["a", "b"])
    expect(discardTargets(files, "b", range)).toEqual([{ path: "a", isNew: false }, { path: "b", isNew: true }])
    expect(discardTargets(files, "c", range)).toEqual([{ path: "c", isNew: false }])
    expect(splitDiscard(discardTargets(files, "a", range))).toEqual({ tracked: ["a"], untracked: ["b"] })
    expect(discardDialogText([{ path: "x/b", isNew: true }]).title).toBe("Удалить «b»?")
    expect(discardDialogText([{ path: "a", isNew: false }, { path: "b", isNew: true }]).title).toBe("Отменить изменения в 2 файлах?")
  })

  it("toggleViewed flips the flag and keeps the content hash", () => {
    const next = toggleViewed({ k: { viewed: true, contentHash: "h" } }, "k")
    expect(next.k).toEqual({ viewed: false, contentHash: "h" })
    expect(toggleViewed({}, "n").n).toEqual({ viewed: true, contentHash: "" })
  })
})
