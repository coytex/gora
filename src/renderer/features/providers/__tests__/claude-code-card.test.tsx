/** «Claude Code на сервере» without a DOM: server-rendered with tRPC stubbed. */
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import type { ClaudeCodeStatus } from "../../../../shared/claude-code"

const data = vi.hoisted(() => ({ status: undefined as unknown }))

vi.mock("../../../lib/trpc", () => {
  const leaf = (value: () => unknown) => new Proxy({}, { get: (_t, key) => key === "useQuery" ? () => ({ data: value() }) : key === "useMutation" ? () => ({ mutate: () => {}, isPending: false }) : key === "invalidate" ? async () => {} : undefined })
  return { trpc: { claudeCode: new Proxy({}, { get: (_t, key) => key === "status" ? leaf(() => data.status) : leaf(() => undefined) }), useUtils: () => ({ claudeCode: { status: { invalidate: async () => {} } }, claude: { models: { cancel: async () => {}, invalidate: async () => {} } } }) } }
})

import { ClaudeCodeCard } from "../claude-code-card"

const model = (value: string, label: string) => ({ value, label })
const status = (over: Partial<ClaudeCodeStatus> = {}): ClaudeCodeStatus => ({
  activeVersion: "2.1.330", source: "image", activatedAt: null, imageVersion: "2.1.330",
  latest: { version: "2.1.332", checkedAt: 1 }, updateAvailable: true, previous: null, downloaded: [],
  job: { kind: null, phase: "idle", version: null, unchanged: false, error: null, change: null, finishedAt: null },
  ...over,
})
const render = (value: ClaudeCodeStatus | undefined) => { data.status = value; return renderToStaticMarkup(<ClaudeCodeCard />) }

describe("«Claude Code на сервере» card", () => {
  it("shows the bundled version, the latest one and «Обновить до …»; no rollback yet", () => {
    const html = render(status())
    expect(html).toContain("Claude Code на сервере")
    expect(html).toContain("из сборки")
    expect(html).toContain("2.1.330")
    expect(html).toContain("Обновить до 2.1.332")
    expect(html).not.toContain("Откатить")
    expect(html).not.toContain("Вернуть версию из сборки")
  })

  it("says «Последняя» instead of the button when nothing newer exists", () => {
    const html = render(status({ updateAvailable: false, latest: { version: "2.1.330", checkedAt: 1 } }))
    expect(html).toContain("Последняя")
    expect(html).not.toContain("Обновить до")
  })

  it("shows each phase of a running update and keeps the button disabled", () => {
    const job = (phase: string) => ({ kind: "update" as const, phase: phase as never, version: "2.1.332", unchanged: false, error: null, change: null, finishedAt: null })
    expect(render(status({ job: job("downloading") }))).toContain("Скачиваю 2.1.332…")
    const verifying = render(status({ job: job("verifying") }))
    expect(verifying).toContain("Проверяю…")
    expect(verifying).toMatch(/<button[^>]*disabled[^>]*>[^<]*(<svg.*?<\/svg>)?Обновить до 2.1.332/)
  })

  it("after an update: the date, «Откатить к 2.1.330» and the model change", () => {
    const at = new Date("2026-11-26T12:00:00Z").getTime()
    const html = render(status({
      activeVersion: "2.1.332", source: "update", activatedAt: at, updateAvailable: false, previous: { version: "2.1.330" }, downloaded: ["2.1.332", "2.1.330"],
      job: { kind: "update", phase: "done", version: "2.1.332", unchanged: false, error: null, finishedAt: at, change: { before: [model("opus", "Opus 5.5"), model("fable", "Fable 5.1")], after: [model("opus", "Opus 5.5"), model("fable", "Fable 5.2")] } },
    }))
    expect(html).toContain("обновлено вами 26 нояб")
    expect(html).toContain("Обновлено до 2.1.332")
    expect(html).toContain("Fable 5.1 → Fable 5.2")
    expect(html).toContain("Откатить к 2.1.330")
    expect(html).toContain("Вернуть версию из сборки")
  })

  it("offers only «Вернуть версию из сборки» when the rollback target is the image", () => {
    const html = render(status({ activeVersion: "2.1.332", source: "update", activatedAt: 1, updateAvailable: false, previous: { version: null } }))
    expect(html.match(/Вернуть версию из сборки/g)).toHaveLength(1)
    expect(html).not.toContain("Откатить к")
  })

  it("words a failed probe with its reason, and says when the list did not change", () => {
    const failed = render(status({ job: { kind: "update", phase: "failed", version: "2.1.332", unchanged: false, error: { code: "probe-failed", detail: "models: timed out" }, change: null, finishedAt: 1 } }))
    expect(failed).toContain("Версия не ответила на проверку")
    expect(failed).toContain("models: timed out")
    const same = render(status({ job: { kind: "update", phase: "done", version: "2.1.331", unchanged: false, error: null, finishedAt: 1, change: { before: [model("opus", "Opus 5.5")], after: [model("opus", "Opus 5.5")] } } }))
    expect(same).toContain("Список моделей не изменился")
  })

  it("shows a loading line before the first answer", () => {
    expect(render(undefined)).toContain("Claude Code на сервере")
  })
})
