import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import { TooltipProvider } from "../../components/ui/tooltip"
import type { DocumentReceiptData } from "./document-chat-messages"
import { DocumentReceiptCard } from "./document-receipt-card"
import { DocumentReceiptGroup } from "./document-receipt-group"

const markup = (node: React.ReactElement) => renderToStaticMarkup(<TooltipProvider>{node}</TooltipProvider>)

function receipt(index: number, action: DocumentReceiptData["action"] = "move"): DocumentReceiptData {
  return { key: `entry:${index}`, title: `Запись ${index}`, action, result: { entryId: `page-${index}`, revision: 3 }, failed: false }
}

function renderReceipt(value: DocumentReceiptData) {
  return <DocumentReceiptCard title={value.title} label="Перемещена" failed={value.failed} unknownOutcome={value.unknownOutcome} undoing={false} canUndo={!value.failed}
    onOpen={() => {}} onUndo={() => {}} onShowProposal={value.result.proposedMarkdown !== undefined ? () => {} : undefined} />
}

describe("document mutation groups", () => {
  it("shows unknown historical comparisons without counting them as changed entries", () => {
    const unknown = { ...receipt(8, "patch"), unknownOutcome: true, result: { entryId: "page-8", proposedMarkdown: "full proposal", comparisonOnly: true } }
    const html = markup(<DocumentReceiptGroup receipts={[unknown]} renderReceipt={renderReceipt} />)
    expect(html).toContain("Результат неизвестен")
    expect(html).toContain('aria-label="Сравнить предложенный текст с записью «Запись 8»"')
    expect(html).not.toMatch(/Изменен[аоы] \d/)
    expect(html).not.toContain("Не применено")
    expect(html).not.toContain("Отменить изменение")
  })

  it("collapses 50 mutations into one summary without mounting a stack of cards", () => {
    const render = vi.fn(renderReceipt)
    const html = markup(<DocumentReceiptGroup receipts={Array.from({ length: 50 }, (_, index) => receipt(index))} renderReceipt={render} />)
    expect(html).toContain("Изменено 50 записей")
    expect(html).toContain("перемещено: 50")
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toContain("Открыть запись")
    expect(html).not.toContain("Отменить изменение")
    expect(render).not.toHaveBeenCalled()
  })

  it("keeps all named open and undo actions inside a bounded scroll list when expanded", () => {
    const html = markup(<DocumentReceiptGroup defaultOpen receipts={Array.from({ length: 50 }, (_, index) => receipt(index))} renderReceipt={renderReceipt} />)
    expect(html).toContain('aria-expanded="true"')
    expect(html).toContain('aria-label="Изменённые записи"')
    expect(html).toContain("max-h-56")
    expect(html).toContain("overflow-y-auto")
    expect(html.match(/aria-label="Открыть запись/g)).toHaveLength(50)
    expect(html.match(/aria-label="Отменить изменение/g)).toHaveLength(50)
    expect(html).toContain('aria-label="Открыть запись «Запись 49»"')
  })

  it("leaves failed proposals visible while successful mutations remain collapsed", () => {
    const failed = { ...receipt(99, "patch"), failed: true, result: { entryId: "page-99", proposedMarkdown: "proposed", error: "Conflict" } }
    const render = vi.fn(renderReceipt)
    const html = markup(<DocumentReceiptGroup receipts={[receipt(1), failed]} renderReceipt={render} />)
    expect(html).toContain("Изменена 1 запись")
    expect(html).toContain("Не применено")
    expect(html).toContain('aria-label="Открыть запись «Запись 99»"')
    expect(html).toContain('aria-label="Посмотреть предложенную правку для записи «Запись 99»"')
    expect(html).not.toContain('aria-label="Открыть запись «Запись 1»"')
    expect(render).toHaveBeenCalledTimes(1)
    expect(render).toHaveBeenCalledWith(failed)
  })

  it("reports mixed action counts and does not claim success for failure-only or empty groups", () => {
    const html = markup(<DocumentReceiptGroup receipts={[receipt(1, "create"), receipt(2, "patch"), receipt(3, "append")]} renderReceipt={renderReceipt} />)
    expect(html).toContain("Изменены 3 записи")
    expect(html).toContain("создано: 1")
    expect(html).toContain("изменено: 1")
    expect(html).toContain("дополнено: 1")
    const failed = { ...receipt(4), failed: true, result: { entryId: "page-4", proposedMarkdown: "proposed" } }
    const failuresOnly = markup(<DocumentReceiptGroup receipts={[failed]} renderReceipt={renderReceipt} />)
    expect(failuresOnly).toContain('aria-label="Посмотреть предложенную правку для записи «Запись 4»"')
    expect(failuresOnly).not.toMatch(/Изменен[аоы] \d/)
    expect(renderToStaticMarkup(<DocumentReceiptGroup receipts={[]} renderReceipt={renderReceipt} />)).toBe("")
  })
})
