import type { DocumentController } from "./document-controller"
import type { DocumentCloseApi } from "../../../shared/document-close"

// Lives beyond DiaryWorkspace mounts, so pending drafts on closed tabs/routes still participate.
export const documentControllers = new Map<string, DocumentController>()
let lifecycle: DocumentLifecycle | undefined
export function registerDocumentController(key: string, controller: DocumentController) {
  documentControllers.set(key, controller)
}
export function unregisterDocumentController(key: string) { documentControllers.delete(key) }

export class DocumentLifecycle {
  private requestId: string | null = null
  allowUnload = false
  constructor(private controllers: Map<string, DocumentController>, private api: DocumentCloseApi,
    private frozen: (value: boolean) => void) {}
  async prepare(requestId: string) {
    if (this.requestId === requestId) return
    if (this.requestId) this.cancel(this.requestId)
    this.requestId = requestId
    this.allowUnload = false
    this.frozen(true)
    try {
      // Include controllers registered by pending navigation while preparation was in flight.
      const prepared = new Set<DocumentController>()
      for (;;) {
        const batch = [...this.controllers.values()].filter(c => !prepared.has(c))
        if (!batch.length) break
        batch.forEach(c => prepared.add(c))
        await Promise.all(batch.map(c => c.prepareClose()))
        if (this.requestId !== requestId) return
      }
      if (this.requestId !== requestId) return
      this.allowUnload = true
      this.api.acknowledge({ requestId, ready: true })
    } catch (error) {
      if (this.requestId !== requestId) return
      this.api.acknowledge({ requestId, ready: false, error: error instanceof Error ? error.message : String(error) })
      this.cancel(requestId)
    }
  }
  cancel(requestId: string) {
    if (this.requestId !== requestId) return
    this.requestId = null
    this.allowUnload = false
    for (const controller of this.controllers.values()) controller.cancelClose()
    this.frozen(false)
  }
}

export function installDocumentLifecycle() {
  if (lifecycle || !window.desktopApi?.documentClose) return
  lifecycle = new DocumentLifecycle(documentControllers, window.desktopApi.documentClose,
    frozen => { document.documentElement.inert = frozen })
  window.desktopApi.documentClose.onPrepare(id => { void lifecycle!.prepare(id) })
  window.desktopApi.documentClose.onCancel(id => lifecycle!.cancel(id))
  window.addEventListener("beforeunload", event => {
    if (lifecycle!.allowUnload || ![...documentControllers.values()].some(c => c.getSnapshot().dirty)) return
    // Unexpected reload/navigation must not bypass the main-process close handshake.
    event.preventDefault()
    event.returnValue = ""
  })
}
