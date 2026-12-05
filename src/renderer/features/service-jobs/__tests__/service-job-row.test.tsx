// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({ openPanel: vi.fn(), runs: [] as unknown[] }))
vi.mock("../../../lib/trpc", () => ({ trpc: { subagents: { backgroundRuns: { useQuery: () => ({ data: h.runs }) } } } }))
vi.mock("../../dock/use-dock", () => ({ useDock: () => ({ openPanel: h.openPanel }) }))

import { ServiceJobRow } from "../service-job-row"
import type { ServiceJobNote } from "../../../../shared/service-jobs"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root | null = null
const note = (patch: Partial<ServiceJobNote> = {}): ServiceJobNote => ({ runId: "run-9", kind: "structure.groups", title: "Группировка действий по смыслу", status: "running", ...patch })
async function mount(n: ServiceJobNote) {
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(<ServiceJobRow note={n} chatId="c1" />))
  return document.querySelector<HTMLElement>("[data-service-job-note]")!
}
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
  h.runs = []
  h.openPanel.mockClear()
})

describe("ServiceJobRow: the chat note of a background job", () => {
  it("is one line: «Фоновая задача:», the title and a status; nothing a person typed", async () => {
    const row = await mount(note())
    expect(row.textContent).toContain("Фоновая задача:")
    expect(row.textContent).toContain("Группировка действий по смыслу")
    expect(row.textContent).toContain("выполняется")
    expect(row.querySelectorAll("[data-tool-row]")).toHaveLength(1)
    expect(row.querySelector("[data-user-bubble]")).toBeNull()
    // the same truncating row as «Субагент закончил»
    expect(row.querySelector("[data-tool-row]")!.className).toContain("h-6")
    expect(row.querySelector(".truncate")).not.toBeNull()
  })

  it("done and failed: the status word and, for a failure, the one-line reason", async () => {
    expect((await mount(note({ status: "done" }))).textContent).toContain("готово")
    await act(async () => root!.unmount())
    document.body.innerHTML = ""
    const failed = await mount(note({ status: "failed", reason: "Kimi: лимит исчерпан" }))
    expect(failed.textContent).toContain("ошибка")
    expect(failed.textContent).toContain("Kimi: лимит исчерпан")
    expect(failed.dataset.jobStatus).toBe("failed")
  })

  it("a stored «running» follows the live helper before the stored note catches up", async () => {
    h.runs = [{ runId: "run-9", status: "succeeded", statusReason: null }]
    const row = await mount(note())
    expect(row.dataset.jobStatus).toBe("done")
    expect(row.textContent).toContain("готово")
  })

  it("a click opens the same helper panel as the banner, for a running job and for a failed one whose live record is gone", async () => {
    for (const status of ["running", "failed"] as const) {
      h.openPanel.mockClear()
      h.runs = []
      const row = await mount(note({ status, reason: "Модель не ответила за 2 минуты" }))
      await act(async () => void row.querySelector<HTMLElement>("[data-tool-row]")!.click())
      expect(h.openPanel).toHaveBeenCalledWith("tasks", { reveal: { kind: "task", taskId: "run:run-9" } })
      await act(async () => root!.unmount())
      document.body.innerHTML = ""
    }
  })

  it("a click opens that helper in «Фоновые задачи»", async () => {
    const row = await mount(note({ status: "done" }))
    await act(async () => void row.querySelector<HTMLElement>("[data-tool-row]")!.click())
    expect(h.openPanel).toHaveBeenCalledWith("tasks", { reveal: { kind: "task", taskId: "run:run-9" } })
  })
})
