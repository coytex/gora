import { describe, expect, it } from "vitest"
import { DOCUMENT_TEMPLATES, createDocumentTemplate } from "./document-templates"

describe("personal document templates", () => {
  it("offers the five promised useful starting points with distinct stable identities", () => {
    expect(DOCUMENT_TEMPLATES.map(item => item.id)).toEqual(["brief", "meeting", "weekly", "research", "project"])
    expect(new Set(DOCUMENT_TEMPLATES.map(item => item.title)).size).toBe(5)
    for (const template of DOCUMENT_TEMPLATES) {
      const page = createDocumentTemplate(template.id, new Date(2026, 9, 12, 12))
      expect(page.title).toBeTruthy()
      expect(page.contentMarkdown).toMatch(/^## /)
      expect(page.contentMarkdown).not.toMatch(/<script|\{\{|https?:\/\//)
    }
  })

  it("gives a meeting a reproducible date and actionable follow-up section", () => {
    const page = createDocumentTemplate("meeting", new Date(2026, 9, 12, 12))
    expect(page.title).toBe("Встреча · 12.10.2026")
    expect(page.contentMarkdown).toContain("## Решения")
    expect(page.contentMarkdown).toContain("## Следующие шаги\n\n- [ ] ")
  })

  it("uses the local week start even across month and year boundaries", () => {
    expect(createDocumentTemplate("weekly", new Date(2027, 0, 3, 12)).title).toBe("Неделя · 28.12.2026")
    expect(createDocumentTemplate("weekly", new Date(2026, 9, 12, 12)).title).toBe("Неделя · 12.10.2026")
    expect(createDocumentTemplate("weekly").contentMarkdown).toContain("## Итоги")
  })

  it("creates independent drafts without inventing tasks or research findings", () => {
    const first = createDocumentTemplate("project")
    first.contentMarkdown = "Edited"
    expect(createDocumentTemplate("project").contentMarkdown).toContain("- [ ] ")
    expect(createDocumentTemplate("research").contentMarkdown).toContain("## Источники")
    expect(createDocumentTemplate("brief").contentMarkdown).toContain("## Критерии успеха")
  })
})
