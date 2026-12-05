import { describe, expect, it } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"
import { EntityActionsButton, EntityContextMenu, type EntityAction } from "../entity-actions"

const actions: EntityAction[] = [
  { id: "rename", label: "Переименовать", onSelect: () => {} },
  { id: "delete", label: "Удалить", destructive: true, separatorBefore: true, onSelect: () => {} },
]

describe("entity actions", () => {
  it("renders the ⋯ trigger with an accessible Russian label", () => {
    const html = renderToStaticMarkup(<EntityActionsButton actions={actions} label="Действия с доской «Дом»" />)
    expect(html).toContain('aria-label="Действия с доской «Дом»"')
    expect(html).toContain('aria-haspopup="menu"')
  })

  it("renders nothing when every action is hidden", () => {
    const hidden = actions.map((action) => ({ ...action, hidden: true }))
    expect(renderToStaticMarkup(<EntityActionsButton actions={hidden} label="x" />)).toBe("")
    expect(renderToStaticMarkup(<EntityContextMenu actions={hidden}><span>row</span></EntityContextMenu>)).toBe("<span>row</span>")
  })

  it("keeps the wrapped row as the context-menu trigger", () => {
    const html = renderToStaticMarkup(<EntityContextMenu actions={actions}><div className="row">Доска</div></EntityContextMenu>)
    expect(html).toContain('class="row"')
    expect(html).toContain("Доска")
  })
})
