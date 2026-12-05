/**
 * Runs an Office preview in a worker thread with a hard V8 heap cap and a time limit. Over either limit the
 * worker is killed and the preview is refused with a reason; the main process only ever holds the file bytes
 * and the finished result. Without a worker file (tests, dev) it runs in-process, still behind openSafeZip.
 */
import { Worker } from "node:worker_threads"
import { OFFICE_LIMITS, OfficeError } from "./limits"
import { previewOffice, type OfficePreview } from "./preview"

export interface PreviewRunOptions { workerPath?: string | null; heapMb?: number; timeoutMs?: number; useSoffice?: boolean }

export function previewOfficeLimited(buffer: Uint8Array, name: string, options: PreviewRunOptions = {}): Promise<OfficePreview> {
  if (!options.workerPath) return previewOffice(buffer, name, { useSoffice: options.useSoffice })
  const heapMb = options.heapMb ?? OFFICE_LIMITS.previewHeapMb
  const timeoutMs = options.timeoutMs ?? OFFICE_LIMITS.previewTimeoutMs
  return new Promise<OfficePreview>((resolve, reject) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    // A worker that cannot start at all (a path Electron cannot load from app.asar) falls back to the in-process
    // preview, still behind openSafeZip; a worker that started and then failed is a real preview error.
    const inProcess = () => { if (settled) return; settled = true; clearTimeout(timer); previewOffice(buffer, name, { useSoffice: options.useSoffice }).then(resolve, reject) }
    let worker: Worker
    try {
      worker = new Worker(options.workerPath!, {
        workerData: { goraOfficePreview: true, buffer: new Uint8Array(buffer), name },
        resourceLimits: { maxOldGenerationSizeMb: heapMb, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
      })
    } catch { return void inProcess() }
    let online = false
    worker.on("online", () => { online = true })
    const finish = (fn: () => void) => { if (settled) return; settled = true; clearTimeout(timer); void worker.terminate(); fn() }
    timer = setTimeout(() => finish(() => reject(new OfficeError(`The preview took longer than ${timeoutMs / 1000} s and was stopped`, "timeout"))), timeoutMs)
    worker.on("message", (msg: { ok: boolean; preview?: OfficePreview; message?: string; code?: string }) =>
      finish(() => (msg.ok && msg.preview ? resolve(msg.preview) : reject(new OfficeError(msg.message ?? "Preview failed", msg.code ?? "failed")))))
    worker.on("error", (error: Error & { code?: string }) => {
      if (!online && !settled && /^ERR_(WORKER_PATH|MODULE_NOT_FOUND|WORKER_INIT_FAILED)$/.test(error.code ?? "")) { void worker.terminate(); return inProcess() }
      finish(() => reject(error.code === "ERR_WORKER_OUT_OF_MEMORY"
        ? new OfficeError(`The preview needed more than ${heapMb} MB of memory and was stopped`, "memory")
        : new OfficeError(`Preview failed: ${error.message}`, "failed")))
    })
    worker.on("exit", (code) => finish(() => reject(new OfficeError(`Preview worker exited (${code})`, "failed"))))
  })
}
