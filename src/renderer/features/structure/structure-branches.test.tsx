// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { BranchCompare, BranchMergePreview, ProjectBranch } from "../../../shared/project-branches"

const h = vi.hoisted(() => ({
  compare: undefined as unknown,
  preview: undefined as unknown,
  merge: vi.fn(async (_i: unknown): Promise<unknown> => ({ ok: true, outcome: { merged: true } })),
  remove: vi.fn(async (_i: unknown): Promise<unknown> => ({ ok: true, id: "wt", branch: "design" })),
  setMeta: vi.fn(async (_i: unknown): Promise<unknown> => ({ ok: true })),
  create: vi.fn(async (_i: unknown): Promise<unknown> => ({ ok: true })),
  invalidate: vi.fn(),
  refetch: vi.fn(),
}))
vi.mock("../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ projectBranches: { invalidate: h.invalidate } }),
    projectBranches: {
      list: { useQuery: () => ({ data: null }) },
      compare: { useQuery: () => ({ data: h.compare, refetch: h.refetch }) },
      mergePreview: { useQuery: () => ({ data: h.preview }) },
      merge: { useMutation: () => ({ mutateAsync: h.merge, isPending: false }) },
      remove: { useMutation: () => ({ mutateAsync: h.remove, isPending: false }) },
      setMeta: { useMutation: () => ({ mutateAsync: h.setMeta, isPending: false }) },
      create: { useMutation: () => ({ mutateAsync: h.create, isPending: false }) },
    },
  },
}))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { BranchesView, BranchSwitch, BranchUnread } from "./structure-branches"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const branch = (over: Partial<ProjectBranch> = {}): ProjectBranch => ({
  id: "worktrees-design", repo: "code", dir: "/p/worktrees/design", relDir: "worktrees/design", branch: "design", head: "abc", detached: false, isPrimary: false, role: "feature",
  label: null, purpose: null, owner: null, applied: false, ahead: 3, behind: 1, dirty: false, changedFiles: 2, lastCommitAt: Date.now() - 3_600_000, snapshotAt: null, ...over,
})
const MAIN = branch({ id: "main", relDir: "code", dir: "/p/code", branch: "beta", isPrimary: true, role: "main", ahead: null, behind: null })
const DESIGN = branch({ label: "дизайн", purpose: "новая главная", role: "experiment", owner: { chatId: "c1", chatName: "Дизайн", taskId: "t1", taskTitle: "Новый дизайн", taskStatus: "done" }, dirty: true })
const OLD = branch({ id: "worktrees-old", relDir: "worktrees/old", dir: "/p/worktrees/old", branch: null, detached: true, role: "unknown", ahead: 0, behind: 0 })

let root: Root | null = null
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const all = (id: string) => Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`))
const click = async (el: Element | null) => {
  expect(el).not.toBeNull()
  await act(async () => void (el as HTMLElement).click())
}
const mount = async (node: React.ReactNode) => {
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(node))
}
const type = async (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value)
    el.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

beforeEach(() => {
  h.compare = undefined
  h.preview = undefined
  for (const fn of [h.merge, h.remove, h.setMeta, h.create, h.invalidate, h.refetch]) fn.mockClear()
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

describe("the «Ветка» picker", () => {
  const pick = vi.fn()
  const manage = vi.fn()
  const switchProps = { branches: [MAIN, DESIGN, OLD], selectedId: "main", onSelect: pick, onManage: manage }

  it("is not there for a project with no checkout; one checkout still has it, for the way to the list of all branches", async () => {
    await mount(<BranchSwitch {...switchProps} branches={[]} />)
    expect(q("structure-branch-switch")).toBeNull()
    await mount(<BranchSwitch {...switchProps} branches={[MAIN]} />)
    expect(q("structure-branch-switch")).not.toBeNull()
    await click(q("structure-branch-switch"))
    await click(q("structure-branch-manage"))
    expect(manage).toHaveBeenCalled()
  })

  it("names the picked branch; each row says its role, purpose, how far it is from main, the last change and who works in it", async () => {
    await mount(<BranchSwitch {...switchProps} />)
    expect(q("structure-branch-switch")!.textContent).toContain("beta")
    await click(q("structure-branch-switch"))
    const rows = all("structure-branch-option")
    expect(rows.map((r) => r.dataset.branch)).toEqual(["main", "worktrees-design", "worktrees-old"])
    const design = rows[1]!.textContent!
    for (const part of ["дизайн", "проба", "новая главная", "впереди на 3", "позади на 1", "есть несохранённые правки", "менялась 1 час назад", "задача «Новый дизайн»"]) expect(design).toContain(part)
    expect(rows[2]!.textContent).toContain("папка без ветки")
    expect(rows[0]!.textContent).toContain("основная")
  })

  it("a pick is reported and the list closes; «Ветки» opens the list view", async () => {
    pick.mockClear()
    manage.mockClear()
    await mount(<BranchSwitch {...switchProps} />)
    await click(q("structure-branch-switch"))
    await click(all("structure-branch-option")[1]!)
    expect(pick).toHaveBeenCalledWith("worktrees-design")
    expect(q("structure-branch-list")).toBeNull()
    await click(q("structure-branch-switch"))
    await click(q("structure-branch-manage"))
    expect(manage).toHaveBeenCalled()
  })
})

describe("the branch list", () => {
  const props = () => ({ projectId: "p", branches: [MAIN, DESIGN, OLD], selectedId: "main", onSelect: vi.fn(), onOpen: vi.fn(), onRead: vi.fn(async () => undefined), onAssign: vi.fn(async () => undefined), onChanged: vi.fn() })
  const card = (id: string) => document.querySelector<HTMLElement>(`[data-testid="branch-card"][data-branch="${id}"]`)!
  const within = (id: string, testId: string) => card(id).querySelector<HTMLElement>(`[data-testid="${testId}"]`)

  it("one card per checkout with the actions that make sense: the main one cannot be compared, merged or removed", async () => {
    await mount(<BranchesView {...props()} />)
    expect(all("branch-card").map((c) => c.dataset.branch)).toEqual(["main", "worktrees-design", "worktrees-old"])
    for (const id of ["branch-compare", "branch-merge", "branch-remove"]) expect(within("main", id)).toBeNull()
    for (const id of ["branch-open", "branch-assign", "branch-rename"]) expect(within("main", id)).not.toBeNull()
    for (const id of ["branch-open", "branch-compare", "branch-assign", "branch-merge", "branch-rename", "branch-remove"]) expect(within("worktrees-design", id)).not.toBeNull()
    expect(card("worktrees-design").textContent).toContain("новая главная")
    expect(card("worktrees-design").textContent).toContain("Код ещё не прочитан")
    expect(card("main").dataset.selected).toBe("true")
  })

  it("«Открыть» picks the branch and goes to the map", async () => {
    const p = props()
    await mount(<BranchesView {...p} />)
    await click(within("worktrees-design", "branch-open"))
    expect(p.onOpen).toHaveBeenCalledWith("worktrees-design")
  })

  it("«Сравнить»: commits and files from git; actions and tables only once both scans exist, with a button that reads them", async () => {
    const p = props()
    const compare = (structure: BranchCompare["structure"]): { ok: true; compare: BranchCompare } => ({ ok: true, compare: { id: "worktrees-design", ahead: 3, behind: 1, files: 2, structure, unread: structure ? [] : ["main", "branch"] } })
    h.compare = compare(null)
    await mount(<BranchesView {...p} />)
    await click(within("worktrees-design", "branch-compare"))
    expect(q("branch-compare-commits")!.textContent).toBe("Коммиты: впереди на 3, позади на 1")
    expect(q("branch-compare-unread")).not.toBeNull()
    await click(q("branch-compare-read"))
    expect(p.onRead.mock.calls.map((c) => (c as unknown[])[0])).toEqual(["main", "worktrees-design"])
    expect(h.refetch).toHaveBeenCalled()
    h.compare = compare({ endpoints: { added: 4, removed: 1, changed: 2 }, tables: { added: 0, removed: 0, changed: 1 } })
    await click(within("worktrees-design", "branch-compare"))
    await click(within("worktrees-design", "branch-compare"))
    expect(q("branch-compare-actions")!.textContent).toBe("Действия: добавлено 4, убрано 1, изменено 2")
    expect(q("branch-compare-tables")!.textContent).toBe("Таблицы: добавлено 0, убрано 0, изменено 1")
  })

  it("«Поручить агенту» sends the owner's words with the branch and its folder to the project chat", async () => {
    const p = props()
    await mount(<BranchesView {...p} />)
    await click(within("worktrees-design", "branch-assign"))
    expect(q("branch-assign-send")!.hasAttribute("disabled")).toBe(true)
    await type(q("branch-assign-text") as HTMLTextAreaElement, "Сделай шапку тёмной")
    await click(q("branch-assign-send"))
    const message = (p.onAssign.mock.calls[0] as unknown[])[0] as string
    expect(message).toContain("«дизайн»")
    expect(message).toContain("worktrees/design")
    expect(message).toContain("Сделай шапку тёмной")
    expect(q("branch-assign-panel")).toBeNull()
  })

  it("a failed send keeps the panel and the words", async () => {
    const p = props()
    p.onAssign = vi.fn(async () => { throw new Error("not sent") })
    await mount(<BranchesView {...p} />)
    await click(within("worktrees-design", "branch-assign"))
    await type(q("branch-assign-text") as HTMLTextAreaElement, "x")
    await click(q("branch-assign-send"))
    expect((q("branch-assign-text") as HTMLTextAreaElement).value).toBe("x")
  })

  const ready: BranchMergePreview = { ok: true, code: "ready", into: "beta", branch: "design", files: ["a.py", "b.py"], uncommitted: true }

  it("«Влить»: shows the files and what happens to unsaved work first, and merges only on «Влить»", async () => {
    h.preview = { ok: true, preview: ready }
    const p = props()
    await mount(<BranchesView {...p} />)
    await click(within("worktrees-design", "branch-merge"))
    const panel = q("branch-merge-panel")!
    expect(panel.textContent).toContain("Изменится 2 файла")
    expect(panel.textContent).toContain("Несохранённые правки сначала сохранятся")
    expect(panel.textContent).toContain("«дизайн»")
    expect(h.merge).not.toHaveBeenCalled()
    await click(q("branch-merge-confirm"))
    expect(h.merge).toHaveBeenCalledWith({ projectId: "p", id: "worktrees-design", confirm: true })
    expect(p.onChanged).toHaveBeenCalled()
  })

  it("«Влить» that cannot go ahead says why and offers no confirm: a conflict names its files", async () => {
    h.preview = { ok: true, preview: { ...ready, ok: false, code: "conflict", conflicts: ["app.py"] } }
    await mount(<BranchesView {...props()} />)
    await click(within("worktrees-design", "branch-merge"))
    expect(q("branch-merge-block")!.textContent).toContain("app.py")
    expect(q("branch-merge-confirm")).toBeNull()
  })

  it("«Убрать»: explains that the branch stays, asks for confirmation, warns about unsaved work, and a refusal is shown, not hidden", async () => {
    h.remove.mockResolvedValueOnce({ ok: false, code: "dirty" })
    const p = props()
    await mount(<BranchesView {...p} />)
    await click(within("worktrees-design", "branch-remove"))
    const panel = q("branch-remove-panel")!
    expect(panel.textContent).toContain("Сама ветка и её коммиты останутся")
    expect(q("branch-remove-dirty")).not.toBeNull()
    expect(h.remove).not.toHaveBeenCalled()
    await click(q("branch-remove-confirm"))
    expect(h.remove).toHaveBeenCalledWith({ projectId: "p", id: "worktrees-design", confirm: true })
    expect(q("branch-remove-panel")).not.toBeNull()
    await click(q("branch-remove-confirm"))
    expect(q("branch-remove-panel")).toBeNull()
    expect(p.onSelect).not.toHaveBeenCalled()
  })

  it("removing the branch that is shown goes back to main", async () => {
    const p = { ...props(), selectedId: "worktrees-design" }
    await mount(<BranchesView {...p} />)
    await click(within("worktrees-design", "branch-remove"))
    await click(q("branch-remove-confirm"))
    expect(p.onSelect).toHaveBeenCalledWith("main")
  })

  it("«Назвать»: label, purpose and role are saved; the main checkout has no role to pick", async () => {
    await mount(<BranchesView {...props()} />)
    await click(within("worktrees-design", "branch-rename"))
    expect(all("branch-rename-role").map((b) => b.dataset.role)).toEqual(["feature", "experiment", "archive", "unknown"])
    await type(q("branch-rename-label") as HTMLInputElement, "новый дизайн")
    await click(all("branch-rename-role").find((b) => b.dataset.role === "archive")!)
    await click(q("branch-rename-save"))
    expect(h.setMeta).toHaveBeenCalledWith({ projectId: "p", id: "worktrees-design", label: "новый дизайн", purpose: "новая главная", role: "archive" })
    await click(within("main", "branch-rename"))
    expect(q("branch-rename-role")).toBeNull()
    await click(q("branch-rename-save"))
    expect(h.setMeta.mock.calls.at(-1)).toEqual([{ projectId: "p", id: "main", label: null, purpose: null }])
  })

  it("«Новая ветка»: the name is needed, and the answer of a refusal is worded", async () => {
    h.create.mockResolvedValueOnce({ ok: false, code: "exists" })
    await mount(<BranchesView {...props()} />)
    await click(q("branch-create-open"))
    expect(q("branch-create-submit")!.hasAttribute("disabled")).toBe(true)
    await type(q("branch-create-name") as HTMLInputElement, "try-it")
    await click(q("branch-create-submit"))
    expect(h.create).toHaveBeenCalledWith({ projectId: "p", name: "try-it" })
    expect(q("branch-create-form")).not.toBeNull()
    await click(q("branch-create-submit"))
    expect(q("branch-create-form")).toBeNull()
    expect(h.invalidate).toHaveBeenCalled()
  })
})

describe("a branch nobody has read yet", () => {
  it("says so and offers the read", async () => {
    const read = vi.fn()
    await mount(<BranchUnread reading={false} onRead={read} />)
    expect(q("structure-branch-unread")!.textContent).toContain("Эту ветку ещё не читали")
    await click(q("structure-branch-read"))
    expect(read).toHaveBeenCalled()
  })
})
