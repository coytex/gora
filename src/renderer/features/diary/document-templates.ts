import { translate } from "../../lib/i18n"

export const DOCUMENT_TEMPLATES = [
  { id: "brief", get title() { return translate("notesEditor.templates.brief.title") }, get description() { return translate("notesEditor.templates.brief.description") } },
  { id: "meeting", get title() { return translate("notesEditor.templates.meeting.title") }, get description() { return translate("notesEditor.templates.meeting.description") } },
  { id: "weekly", get title() { return translate("notesEditor.templates.weekly.title") }, get description() { return translate("notesEditor.templates.weekly.description") } },
  { id: "research", get title() { return translate("notesEditor.templates.research.title") }, get description() { return translate("notesEditor.templates.research.description") } },
  { id: "project", get title() { return translate("notesEditor.templates.project.title") }, get description() { return translate("notesEditor.templates.project.description") } },
] as const

export type DocumentTemplateId = typeof DOCUMENT_TEMPLATES[number]["id"]
export type DocumentTemplate = { title: string; contentMarkdown: string }

function localDate(date: Date) {
  return `${String(date.getDate()).padStart(2, "0")}.${String(date.getMonth() + 1).padStart(2, "0")}.${date.getFullYear()}`
}

export function createDocumentTemplate(id: DocumentTemplateId, date = new Date()): DocumentTemplate {
  const template = DOCUMENT_TEMPLATES.find(item => item.id === id)!
  const start = new Date(date)
  if (id === "weekly") start.setDate(start.getDate() - (start.getDay() + 6) % 7)
  const title = id === "meeting" || id === "weekly" ? translate("notesEditor.templates.dated", { title: template.title, date: localDate(start) }) : template.title
  return { title, contentMarkdown: translate(`notesEditor.templates.${id}.content`) }
}
