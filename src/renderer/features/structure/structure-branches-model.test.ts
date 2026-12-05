// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest"
import type { ProjectBranch } from "../../../shared/project-branches"
import { translate } from "../../lib/i18n"
import { actionErrorKey, branchArg, branchFacts, branchTitle, loadBranchPick, mergeBlock, ownerLine, pickedBranch, saveBranchPick } from "./structure-branches-model"

const t = (key: string, params?: Record<string, string | number>) => translate(key, params)
const NOW = 1_800_000_000_000
const branch = (over: Partial<ProjectBranch> = {}): ProjectBranch => ({
  id: "wt", repo: "", dir: "/p/wt", relDir: "wt", branch: "design", head: "abc", detached: false, isPrimary: false, role: "feature", label: null, purpose: null, owner: null, applied: false,
  ahead: 0, behind: 0, dirty: false, changedFiles: 0, lastCommitAt: null, snapshotAt: null, ...over,
})

describe("how a branch is named and described", () => {
  it("the owner's label, else the git branch, else «папка без ветки»", () => {
    expect(branchTitle(branch({ label: "дизайн" }), t)).toBe("дизайн")
    expect(branchTitle(branch(), t)).toBe("design")
    expect(branchTitle(branch({ branch: null, detached: true }), t)).toBe("папка без ветки")
  })

  it("facts: in step, ahead and behind, unsaved changes, last change; the main checkout has no ahead/behind", () => {
    const at = NOW - 3 * 3_600_000
    expect(branchFacts(branch({ lastCommitAt: at }), t, "ru", NOW)).toEqual(["как в основной", "менялась 3 часа назад"])
    expect(branchFacts(branch({ ahead: 3, behind: 1, dirty: true, lastCommitAt: at }), t, "ru", NOW)).toEqual(["впереди на 3", "позади на 1", "есть несохранённые правки", "менялась 3 часа назад"])
    expect(branchFacts(branch({ ahead: 0, behind: 2 }), t, "ru", NOW)).toEqual(["позади на 2", "правок не было"])
    expect(branchFacts(branch({ isPrimary: true, ahead: null, behind: null, lastCommitAt: at }), t, "ru", NOW)).toEqual(["менялась 3 часа назад"])
  })

  it("who works in it: the task first, else the chat, else nobody", () => {
    expect(ownerLine(branch(), t)).toBeNull()
    expect(ownerLine(branch({ owner: { chatId: "c", chatName: "Дизайн", taskId: "t", taskTitle: "Новый дизайн", taskStatus: "running" } }), t)).toBe("задача «Новый дизайн»")
    expect(ownerLine(branch({ owner: { chatId: "c", chatName: "Дизайн", taskId: null, taskTitle: null, taskStatus: null } }), t)).toBe("чат «Дизайн»")
  })
})

describe("the picked branch", () => {
  beforeEach(() => window.localStorage.clear())
  const list = [branch({ id: "main", isPrimary: true }), branch({ id: "wt" })]

  it("is remembered per project, and a branch that is gone falls back to main", () => {
    expect(loadBranchPick("p")).toBeNull()
    saveBranchPick("p", "wt")
    expect(loadBranchPick("p")).toBe("wt")
    expect(loadBranchPick("other")).toBeNull()
    expect(pickedBranch(list, "wt")).toBe("wt")
    expect(pickedBranch(list, "removed")).toBe("main")
    expect(pickedBranch(list, null)).toBe("main")
    expect(pickedBranch([], "wt")).toBe("main")
  })

  it("the main checkout asks the server for nothing extra", () => {
    expect(branchArg("main")).toBeUndefined()
    expect(branchArg("wt")).toBe("wt")
  })

  it("works with the storage blocked", () => {
    const original = Storage.prototype.getItem
    Storage.prototype.getItem = () => { throw new Error("blocked") }
    expect(loadBranchPick("p")).toBeNull()
    Storage.prototype.getItem = original
  })
})

describe("why a merge or a removal is refused, in words", () => {
  const preview = (code: Parameters<typeof mergeBlock>[0]["code"], conflicts?: string[]) => ({ ok: code === "ready", code, into: "beta", branch: "d", files: [], uncommitted: false, ...(conflicts ? { conflicts } : {}) })
  it("every blocked preview has a sentence; a ready one has none", () => {
    expect(mergeBlock(preview("ready"))).toBeNull()
    for (const code of ["primary", "no-branch", "main-dirty", "nothing", "conflict"] as const) {
      const block = mergeBlock(preview(code))!
      expect(t(block.key, block.params)).not.toMatch(/^structure\./)
    }
    const conflict = mergeBlock(preview("conflict", ["a.py", "b.py"]))!
    expect(t(conflict.key, conflict.params)).toContain("a.py, b.py")
  })

  it("remove and create refusals map to their own sentences", () => {
    for (const code of ["primary", "dirty", "in-use", "not-found", "no-repo", "failed"]) expect(t(actionErrorKey("remove", code))).not.toMatch(/^structure\./)
    for (const code of ["exists", "invalid", "failed", "not-found"]) expect(t(actionErrorKey("create", code))).not.toMatch(/^structure\./)
    expect(t(actionErrorKey("remove", "dirty"))).toMatch(/несохран/)
  })
})
