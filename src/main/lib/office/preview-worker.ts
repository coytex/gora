/**
 * Worker-thread entry of the Office preview (bundled as its own file; see preview-runner.ts). It does the whole
 * render, so a hostile file can only exhaust this thread's capped heap, never the host process.
 */
import { isMainThread, parentPort, workerData } from "node:worker_threads"
import { OfficeError } from "./limits"
import { previewOffice } from "./preview"

interface WorkerInput { goraOfficePreview: true; buffer: Uint8Array; name: string }

if (!isMainThread && parentPort && (workerData as WorkerInput | undefined)?.goraOfficePreview) {
  const port = parentPort
  const { buffer, name } = workerData as WorkerInput
  previewOffice(buffer, name).then(
    (preview) => port.postMessage({ ok: true, preview }),
    (error: unknown) => port.postMessage({ ok: false, message: error instanceof Error ? error.message : String(error), code: error instanceof OfficeError ? error.code : "failed" }),
  )
}
