"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { EditorView } from "@codemirror/view"
import { toast } from "sonner"
import { ArrowLeft, Check } from "../../icons/gora"
import { Button } from "../../components/ui/button"
import { currentIntlLocale, translate, useT } from "../../lib/i18n"
import { trpc } from "../../lib/trpc"
import { MarkdownEditor, type EditorMode } from "../diary/markdown-editor"
import { markdownImageResolver } from "../diary/markdown-live-preview"
import { imageMarkdown, isUntitledNote, noteStem, noteTitle, parentPath, resolveNoteImage } from "./files-format"
import { NoteSaver, type SaverStatus } from "./note-saver"
import "../diary/markdown-editor.css"

const statusLabel = (status: SaverStatus) => translate(`files.editor.status.${status}`)

function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

/** A markdown file opened like a note: live formatting, autosave, conflict-safe. */
export function FilesNoteEditor({ path: initialPath, onClose, onRenamed }: { path: string; onClose: () => void; onRenamed: (path: string) => void }) {
  const t = useT()
  const utils = trpc.useUtils()
  const [path, setPath] = useState(initialPath)
  const note = trpc.fileManager.readNote.useQuery({ path: initialPath }, { staleTime: Infinity, refetchOnWindowFocus: false, gcTime: 0 })
  const writeNote = trpc.fileManager.writeNote.useMutation()
  const rename = trpc.fileManager.rename.useMutation()
  const uploadImage = trpc.fileManager.uploadImage.useMutation()
  const [text, setText] = useState<string | null>(null)
  const [status, setStatus] = useState<SaverStatus>("saved")
  const [mode, setMode] = useState<EditorMode>("live")
  const [resetToken, setResetToken] = useState(0)
  const [conflict, setConflict] = useState<{ text: string; revision: string } | null>(null)
  const saver = useRef<NoteSaver | null>(null)
  const pathRef = useRef(path); pathRef.current = path
  const textRef = useRef(text); textRef.current = text

  useEffect(() => {
    if (!note.data || saver.current) return
    setText(note.data.text)
    saver.current = new NoteSaver(
      note.data.revision,
      async (body, baseRevision) => writeNote.mutateAsync({ path: pathRef.current, text: body, baseRevision }),
      async (next, detail) => {
        setStatus(next)
        if (next === "conflict") {
          const theirs = await utils.fileManager.readNote.fetch({ path: pathRef.current }, { staleTime: 0 })
          setConflict({ text: theirs.text, revision: theirs.revision })
        } else if (next === "error") {
          toast.error(detail?.error instanceof Error ? detail.error.message : translate("files.note.notSaved"))
        } else if (next === "saved") {
          void utils.fileManager.list.invalidate()
          // Title comes from the first line: an untitled note takes its file name from it.
          const current = textRef.current ?? ""
          const name = pathRef.current.split("/").pop() ?? ""
          const stem = noteStem(noteTitle(current))
          if (isUntitledNote(name) && noteTitle(current) && `${stem}.md` !== name) {
            try {
              const renamed = await rename.mutateAsync({ path: pathRef.current, name: `${stem}.md` })
              setPath(renamed.path); onRenamed(renamed.path)
            } catch { /* a note with that title exists: keep the current name */ }
          }
        }
      },
    )
    return undefined
  }, [note.data])

  // Save on close/unmount; never lose the last keystrokes.
  useEffect(() => () => { const s = saver.current; if (s) { void s.flush().finally(() => s.dispose()) } }, [])

  const insertImages = async (view: EditorView, files: File[], at?: number) => {
    const images = files.filter((file) => file.type.startsWith("image/"))
    if (!images.length) return false
    const pieces: string[] = []
    for (const file of images) {
      if (file.size > 20 * 1024 * 1024) { toast.error(translate("files.note.tooLarge", { name: file.name })); continue }
      const ext = (file.type.split("/")[1] ?? "png").replace("jpeg", "jpg").replace(/[^a-z0-9]/g, "")
      const name = file.name && file.name !== "image.png" ? file.name : `${translate("files.note.imageName", { date: new Date().toLocaleString(currentIntlLocale()).replace(/[/:]/g, "-").replace(",", "") })}.${ext}`
      try {
        const entry = await uploadImage.mutateAsync({ dir: parentPath(pathRef.current) ?? pathRef.current, name, base64: await toBase64(file) })
        pieces.push(imageMarkdown(entry.name))
      } catch (error) { toast.error(error instanceof Error ? error.message : String(error)) }
    }
    if (!pieces.length) return true
    // Images go on their own lines after the line under the cursor/drop point, never inside a word.
    const line = view.state.doc.lineAt(at ?? view.state.selection.main.head)
    const insert = `${line.length ? "\n" : ""}${pieces.join("\n")}\n`
    view.dispatch({ changes: { from: line.to, insert }, selection: { anchor: line.to + insert.length } })
    void utils.fileManager.list.invalidate()
    return true
  }

  const extensions = useMemo(() => [
    markdownImageResolver.of((url) => resolveNoteImage(pathRef.current, url)),
    EditorView.domEventHandlers({
      paste(event, view) {
        const files = Array.from(event.clipboardData?.files ?? [])
        if (!files.some((f) => f.type.startsWith("image/"))) return false
        event.preventDefault(); void insertImages(view, files); return true
      },
      drop(event, view) {
        const files = Array.from(event.dataTransfer?.files ?? [])
        if (!files.some((f) => f.type.startsWith("image/"))) return false
        event.preventDefault(); event.stopPropagation()
        const at = view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? undefined
        void insertImages(view, files, at); return true
      },
    }),
    // Notes shortcut: "[] " at the start of a line becomes a checklist item.
    EditorView.inputHandler.of((view, from, to, inserted) => {
      if (inserted !== " ") return false
      const line = view.state.doc.lineAt(from)
      const before = view.state.sliceDoc(line.from, from)
      if (!/^\s*\[\s?\]$/.test(before)) return false
      const indent = before.match(/^\s*/)![0]
      view.dispatch({ changes: { from: line.from, to, insert: `${indent}- [ ] ` }, selection: { anchor: line.from + indent.length + 6 } })
      return true
    }),
  ], [])

  if (note.error) return (
    <div className="files-note"><div className="files-empty"><p className="files-empty-title">{t("files.note.openFailed")}</p><p className="files-muted">{note.error.message}</p><Button size="sm" variant="outline" onClick={onClose}>{t("common.back")}</Button></div></div>
  )
  const title = noteTitle(text ?? "") || (path.split("/").pop() ?? "").replace(/\.(md|markdown)$/i, "")

  return (
    <div className="files-note diary-document-page">
      <div className="files-note-head">
        <button type="button" className="files-icon-btn" aria-label={t("files.editor.back")} onClick={() => { void saver.current?.flush(); onClose() }}><ArrowLeft className="h-4 w-4" /></button>
        <span className="files-note-title" title={path}>{title || t("files.note.untitled")}</span>
        <span className="flex-1" />
        <span className={status === "error" || status === "conflict" ? "files-note-status is-alert" : "files-note-status"} aria-live="polite">
          {status === "saved" && <Check className="h-4 w-4" />}{statusLabel(status)}
        </span>
      </div>
      {conflict && (
        <div className="files-note-conflict" role="alert">
          <span><b>{t("files.editor.conflictTitle")}</b> {t("files.editor.conflictHint")}</span>
          <span className="flex-1" />
          <Button size="sm" variant="outline" onClick={() => { saver.current?.takeTheirs(conflict.revision); setText(conflict.text); setResetToken((n) => n + 1); setConflict(null) }}>{t("files.editor.takeTheirs")}</Button>
          <Button size="sm" onClick={() => { const mine = textRef.current ?? ""; setConflict(null); void saver.current?.keepMine(mine, conflict.revision) }}>{t("files.editor.keepMine")}</Button>
        </div>
      )}
      <div className="files-note-body">
        {text === null ? <p className="files-muted p-6">{t("common.loading")}</p> : (
          <MarkdownEditor documentId={initialPath} cacheKey={`files-note:${initialPath}`} value={text} mode={mode} onModeChange={setMode}
            onChange={(value) => { setText(value); saver.current?.change(value) }} onSelection={() => {}} onSave={() => void saver.current?.flush()}
            entries={[]} onOpenLink={() => {}} formatting resetHistoryToken={resetToken} extensions={extensions}
            placeholderText={t("files.note.placeholder")} />
        )}
      </div>
    </div>
  )
}
