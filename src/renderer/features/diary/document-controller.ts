import { selectionForDocumentSnapshot } from "../../../shared/document-context"
import { translate } from "../../lib/i18n"

export type DocumentValue = { id: string; title: string; contentMarkdown: string; revision: number; legacyConflict?: boolean; alternativeContent?: string | null }
export type RecoveryDraft = { title: string; contentMarkdown: string; baseRevision: number }
export type DocumentState = { title: string; markdown: string; revision: number; dirty: boolean; saving: boolean;
  error: string | null; conflict: boolean; external: DocumentValue | null }
export type DocumentIO = {
  save: (input: { id: string; title: string; contentMarkdown: string; expectedRevision: number; expectedTitle?: string; expectedMarkdown?: string; resolveLegacyConflict?: boolean }) => Promise<{ title: string; contentMarkdown: string | null; revision: number }>
  recover: () => Promise<RecoveryDraft | null>
  persistDraft: (draft: RecoveryDraft) => Promise<unknown>
  clearDraft: () => Promise<unknown>
}

/** One controller per document, retained when its editor tab unmounts. */
export class DocumentController {
  readonly id: string
  private state: DocumentState
  private listeners = new Set<() => void>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private saving: Promise<void> | null = null
  private recoveryQueue: Promise<unknown> = Promise.resolve()
  private acknowledged: DocumentValue
  private resolveLegacy = false
  private version = 0
  private closing = false
  private inFlight: { title: string; contentMarkdown: string } | null = null
  private editorSelection = { from: 0, to: 0 }
  get selection() {
    return selectionForDocumentSnapshot(this.state.markdown, this.editorSelection) ?? { from: 0, to: 0 }
  }
  set selection(value: { from: number; to: number }) {
    this.editorSelection = selectionForDocumentSnapshot(this.state.markdown, value) ?? { from: 0, to: 0 }
  }
  constructor(entry: DocumentValue, private io: DocumentIO, private delay = 600) {
    this.id = entry.id
    this.acknowledged = entry
    this.state = { title: entry.title, markdown: entry.contentMarkdown, revision: entry.revision,
      dirty: false, saving: false, error: null, conflict: !!entry.legacyConflict, external: entry.legacyConflict ? { ...entry, contentMarkdown: entry.alternativeContent ?? entry.contentMarkdown } : null }
  }
  getSnapshot = () => this.state
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  private set(patch: Partial<DocumentState>) {
    // External revisions/recovery can replace text before React updates CodeMirror.
    // Coordinates from the old source must not be sent with the new snapshot.
    if (patch.markdown !== undefined && patch.markdown !== this.state.markdown) {
      this.editorSelection = { from: 0, to: 0 }
    }
    this.state = { ...this.state, ...patch }
    this.listeners.forEach(fn => fn())
  }
  async hydrate() {
    const version = this.version
    const draft = await this.io.recover()
    if (!draft || version !== this.version || (draft.title === this.state.title && draft.contentMarkdown === this.state.markdown)) return
    const current = { id: this.id, title: this.state.title, contentMarkdown: this.state.markdown, revision: this.state.revision }
    this.set({ title: draft.title, markdown: draft.contentMarkdown, dirty: true,
      conflict: this.state.conflict || draft.baseRevision !== this.state.revision, external: this.state.external ?? (draft.baseRevision !== this.state.revision ? current : null) })
  }
  edit(patch: { title?: string; markdown?: string }) {
    if (this.closing) return
    this.version++
    this.set({ ...patch, dirty: true, error: null })
    this.persist()
    clearTimeout(this.timer)
    this.timer = setTimeout(() => { void this.flush().catch(() => {}) }, this.delay)
  }
  private persist() {
    const draft = { title: this.state.title, contentMarkdown: this.state.markdown, baseRevision: this.state.revision }
    this.recoveryQueue = this.recoveryQueue.catch(() => {}).then(() => this.io.persistDraft(draft))
    this.recoveryQueue.catch(error => { this.set({ error: translate("notesEditor.controller.draftFailed", { error: String(error) }) }) })
  }
  receive(entry: DocumentValue) {
    if (entry.revision < this.state.revision) return
    const sameContent = entry.title === this.acknowledged.title && entry.contentMarkdown === this.acknowledged.contentMarkdown
    if (entry.revision === this.state.revision && sameContent && !entry.legacyConflict) return
    // Data events may arrive before the mutation response of our own save.
    if (this.inFlight?.title === entry.title && this.inFlight.contentMarkdown === entry.contentMarkdown) return
    if (this.state.dirty || entry.revision === this.state.revision || entry.legacyConflict) {
      this.set({ conflict: true, external: entry.legacyConflict ? { ...entry, contentMarkdown: entry.alternativeContent ?? entry.contentMarkdown } : entry })
      return
    }
    this.acknowledged = entry
    this.set({ title: entry.title, markdown: entry.contentMarkdown, revision: entry.revision, conflict: false, external: null })
  }
  /** Explicit user choice after seeing both versions. */
  resolve(choice: "mine" | "external") {
    if (this.closing) return
    const external = this.state.external
    if (!external) return
    this.resolveLegacy = !!external.legacyConflict
    this.acknowledged = external
    this.set({ revision: external.revision, conflict: false, external: null,
      ...(choice === "external" ? { title: external.title, markdown: external.contentMarkdown } : {}) })
    this.edit({})
  }
  flush(): Promise<void> {
    clearTimeout(this.timer)
    if (this.saving) return this.saving
    this.saving = this.saveLoop().finally(() => { this.saving = null })
    return this.saving
  }
  private async saveLoop() {
    if (this.state.conflict) throw new Error(`CONFLICT: ${translate("notesEditor.controller.resolveConflict")}`)
    try {
      while (this.state.dirty) {
        const version = this.version
        const payload = { id: this.id, title: this.state.title || translate("notesEditor.shared.untitled"), contentMarkdown: this.state.markdown, expectedRevision: this.state.revision, expectedTitle: this.acknowledged.title, expectedMarkdown: this.acknowledged.contentMarkdown, resolveLegacyConflict: this.resolveLegacy }
        this.inFlight = payload
        this.set({ saving: true, error: null })
        await this.recoveryQueue
        if (this.state.conflict) throw new Error(`CONFLICT: ${translate("notesEditor.controller.conflict")}`)
        const saved = await this.io.save(payload)
        this.inFlight = null
        this.resolveLegacy = false
        this.acknowledged = { id: this.id, title: saved.title, contentMarkdown: saved.contentMarkdown ?? payload.contentMarkdown, revision: saved.revision }
        this.set({ revision: saved.revision, dirty: this.version !== version, saving: false })
        if (this.state.dirty) this.persist()
        else {
          // Queue deletion before later edits enqueue their replacement draft.
          this.recoveryQueue = this.recoveryQueue.then(() => this.io.clearDraft())
          await this.recoveryQueue
        }
      }
    } catch (error) {
      this.inFlight = null
      this.set({ saving: false, error: error instanceof Error ? error.message : String(error) })
      throw error
    }
  }
  /** A failed database save is safe to close only after the latest recovery write ACK. */
  async prepareClose() {
    this.closing = true
    clearTimeout(this.timer)
    if (!this.state.dirty && !this.saving) return
    try { await this.flush() }
    catch {
      if (this.state.dirty) {
        this.persist()
        await this.recoveryQueue
      }
    }
  }
  cancelClose() { this.closing = false }
  dispose() { clearTimeout(this.timer) }
}
