export const DOCUMENT_CLOSE_PREPARE = "documents:prepare-close"
export const DOCUMENT_CLOSE_ACK = "documents:close-ack"
export const DOCUMENT_CLOSE_CANCEL = "documents:cancel-close"
export type DocumentCloseAck = { requestId: string; ready: boolean; error?: string }
export type DocumentCloseApi = {
  onPrepare: (callback: (requestId: string) => void) => () => void
  onCancel: (callback: (requestId: string) => void) => () => void
  acknowledge: (result: DocumentCloseAck) => void
}
