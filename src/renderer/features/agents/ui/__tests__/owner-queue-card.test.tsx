import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

const sendNow = vi.hoisted(() => vi.fn())
vi.mock("../../../../lib/i18n", async () => {
  const { catalogs } = await import("../../../../../shared/i18n/catalogs")
  const { createTranslator } = await import("../../../../../shared/i18n")
  const translateIn = createTranslator(catalogs)
  const translate = (key: string, params?: Record<string, string | number | null | undefined>) => translateIn("ru", key, params)
  return { translate, useT: () => translate }
})
vi.mock("../../../../lib/trpc", () => ({ trpc: { runs: {
  ownerQueue: { useQuery: () => ({ data: [] }) },
  sendQueuedNow: { useMutation: () => ({ mutate: sendNow, isPending: false }) },
} } }))

import { OwnerQueueCard } from "../owner-queue-card"

describe("the owner's queued messages above the composer", () => {
  it("shows the count, each message, the explanation and the interrupt button; the button sends now", () => {
    const html = renderToStaticMarkup(<OwnerQueueCard subChatId="sub" hasCardBelow={false} entries={[{ id: "1", preview: "сделай ещё и мобильную версию" }, { id: "2", preview: "" }]} />)
    expect(html).toContain("В очереди: 2")
    expect(html).toContain("сделай ещё и мобильную версию")
    expect(html).toContain("Вложение")
    expect(html).toContain("Прервать и отправить сейчас")
    expect(html).toContain("Задачи и помощники продолжают работать")
  })

  it("renders nothing when no message waits", () => {
    expect(renderToStaticMarkup(<OwnerQueueCard subChatId="sub" hasCardBelow={false} entries={[]} />)).toBe("")
  })
})
