import { parser } from "@lezer/markdown"
import { dirtyDraftConflict, revisionConflict } from "./revision-conflict"
import { isNull } from "drizzle-orm"
import { getDatabase } from "../db"
import { diaryEntries } from "../db/schema"
import { legacyDiaryMarkdown } from "../../../shared/diary-markdown"
import { getDiaryEntry, updateDiaryEntry } from "./diary"
import { getDiaryDraft } from "./diary-workspace"

/** Only title targets are changed; aliases, paths and literal code stay untouched. */
export function rewriteWikiTitle(source: string, oldTitle: string, newTitle: string) {
  const code: Array<{ from: number; to: number }> = []
  parser.parse(source).iterate({
    enter(node) {
      if (["FencedCode", "CodeBlock", "InlineCode"].includes(node.name)) {
        code.push({ from: node.from, to: node.to })
        return false
      }
    },
  })
  let changed = 0
  const contentMarkdown = source.replace(/\[\[([^\]\n]+)\]\]/g, (full, body: string, offset: number) => {
    if (code.some(range => range.from <= offset && range.to >= offset + full.length)) return full
    if (offset > 0 && source[offset - 1] === "\\") return full
    const divider = body.indexOf("|")
    const target = divider < 0 ? body : body.slice(0, divider)
    if (target !== oldTitle || target.includes("/")) return full
    changed++
    return `[[${newTitle}${divider < 0 ? "" : body.slice(divider)}]]`
  })
  return { contentMarkdown, changed }
}

export function rewriteDiaryLinks(input: {
  entryId: string
  oldTitle: string
  newTitle: string
  expectedRevision: number
  actor?: "user" | "ai"
}) {
  if (!input.oldTitle || !input.newTitle || /[\[\]\n|/]/.test(input.newTitle)) throw new Error("Invalid wikilink title")
  const db = getDatabase()
  return db.transaction(() => {
    const target = getDiaryEntry(input.entryId)
    if (!target || target.deletedAt) throw new Error("Entry not found")
    if (target.revision !== input.expectedRevision || target.title !== input.newTitle) throw revisionConflict()
    if(input.oldTitle === input.newTitle) return {changed:0,linksChanged:0}
    const entries = db.select().from(diaryEntries).where(isNull(diaryEntries.deletedAt)).all()
    if (entries.some(entry => entry.id !== target.id && (entry.title === input.oldTitle || entry.title === input.newTitle))) {
      throw new Error("AMBIGUOUS_WIKILINK_TITLE")
    }
    const proposals = entries.flatMap(entry => {
      const markdown = entry.contentMarkdown ?? legacyDiaryMarkdown(entry.content, entry.contentHtml).markdown
      const rewrite = rewriteWikiTitle(markdown, input.oldTitle, input.newTitle)
      if (!rewrite.changed) return []
      const draft = getDiaryDraft(entry.id)
      if (draft && (draft.contentMarkdown !== markdown || (draft.title !== undefined && draft.title !== entry.title))) {
        throw dirtyDraftConflict()
      }
      return [{ entry, rewrite }]
    })
    // Every write uses the common CAS/history/permission service. A later failure
    // rolls the entire repair back rather than leaving a partially renamed corpus.
    for (const { entry, rewrite } of proposals) {
      updateDiaryEntry({ id: entry.id, contentMarkdown: rewrite.contentMarkdown, expectedRevision: entry.revision, actor: input.actor })
    }
    return { changed: proposals.length, linksChanged: proposals.reduce((sum, item) => sum + item.rewrite.changed, 0) }
  })
}
