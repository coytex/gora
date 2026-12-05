import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { TooltipProvider } from "../../components/ui/tooltip"
import { DocumentReceiptCard, type DocumentReceiptCardProps } from "./document-receipt-card"

const render = (node: React.ReactElement) => renderToStaticMarkup(<TooltipProvider>{node}</TooltipProvider>)

const props: DocumentReceiptCardProps = {
  title: "План на неделю",
  label: "Изменена",
  failed: false,
  undoing: false,
  canUndo: true,
  onOpen: () => {},
  onUndo: () => {},
}

describe("document mutation receipt", () => {
  it("offers only comparison for an unknown outcome and asks to check the current record", () => {
    const html = render(<DocumentReceiptCard {...props} unknownOutcome onShowProposal={() => {}} />)
    expect(html).toContain("Результат неизвестен")
    expect(html).toContain('aria-label="Сравнить предложенный текст с записью «План на неделю»"')
    expect(html).toContain('data-gora-icon="FileDiff"')
    expect(html).toContain("Проверьте текущую запись")
    expect(html).not.toContain("Не применено")
    expect(html).not.toContain("Изменена")
    expect(html).not.toContain("Отменить изменение")
  })

  it("names the document and both actions while using the Gora icons", () => {
    const html = render(<DocumentReceiptCard {...props} />)
    expect(html).toContain('aria-label="Открыть запись «План на неделю»"')
    expect(html).toContain('title="План на неделю"')
    expect(html).toContain('aria-label="Отменить изменение «План на неделю»"')
    expect(html).toContain("Изменена")
    expect(html).toContain('data-gora-icon="FileText"')
    expect(html).toContain('data-gora-icon="Undo2"')
    expect(html).not.toContain("предложенную правку")
  })

  it("disables undo while it is running without disabling opening the document", () => {
    const html = render(<DocumentReceiptCard {...props} undoing />)
    const buttons = html.match(/<button\b[^>]*>/g) ?? []
    const undo = buttons.find(button => button.includes('aria-label="Отменить изменение'))
    const open = buttons.find(button => button.includes('aria-label="Открыть запись'))
    expect(undo).toContain('disabled=""')
    expect(undo).toContain('aria-busy="true"')
    expect(open).not.toContain('disabled=""')
  })

  it("shows a failed proposal without claiming success or offering undo", () => {
    const html = render(<DocumentReceiptCard {...props} failed onShowProposal={() => {}} />)
    expect(html).toContain("Не применено")
    expect(html).toContain('aria-label="Посмотреть предложенную правку для записи «План на неделю»"')
    expect(html).not.toContain("Изменена")
    expect(html).not.toContain("Отменить изменение")
    expect(html).toContain('aria-label="Открыть запись «План на неделю»"')
  })

  it("omits undo for a mutation without a restorable prior revision", () => {
    const html = render(<DocumentReceiptCard {...props} canUndo={false} />)
    expect(html).not.toContain("Отменить изменение")
    expect(html).toContain("Изменена")
  })
})
