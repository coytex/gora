import { randomUUID } from "node:crypto"
import { DOCUMENT_CLOSE_PREPARE, DOCUMENT_CLOSE_CANCEL, type DocumentCloseAck } from "../../shared/document-close"

type Target = { id: number; send: (channel: string, requestId: string) => void }
type Pending = { id: string; targets: Target[]; waiting: Set<number>; timer: ReturnType<typeof setTimeout>; resolve: () => void; reject: (error: Error) => void }

/** Grants teardown permission only after all identified renderers acknowledge durability. */
export class DocumentCloseHandshake {
  private pending: Pending | null = null
  prepare(targets: Target[], timeoutMs = 12000): Promise<void> {
    this.cancel("Superseded by another close request")
    if (!targets.length) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const id = randomUUID()
      this.pending = { id, targets, waiting: new Set(targets.map(t => t.id)), resolve, reject,
        timer: setTimeout(() => this.cancel("Document preparation timed out; the app remains open"), timeoutMs) }
      try { for (const target of targets) target.send(DOCUMENT_CLOSE_PREPARE, id) }
      catch (error) { this.cancel(error instanceof Error ? error.message : String(error)) }
    })
  }
  acknowledge(senderId: number, ack: DocumentCloseAck) {
    const pending = this.pending
    if (!pending || ack.requestId !== pending.id || !pending.waiting.has(senderId)) return
    if (!ack.ready) { this.cancel(ack.error || "Document recovery failed"); return }
    pending.waiting.delete(senderId)
    if (!pending.waiting.size) {
      clearTimeout(pending.timer)
      this.pending = null
      pending.resolve()
    }
  }
  cancel(message: string) {
    const pending = this.pending
    if (!pending) return
    this.pending = null
    clearTimeout(pending.timer)
    for (const target of pending.targets) { try { target.send(DOCUMENT_CLOSE_CANCEL, pending.id) } catch { /* Destroyed renderer cannot receive cancellation. */ } }
    pending.reject(new Error(message))
  }
}
