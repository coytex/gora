/** The plugin's sandboxed half: reads the document, exports, and streams the result to the UI half in pieces. */
import { countScope, runExport } from "./exporter"
import { LIMITS, type Counts, type ExportOptions, type ToCode, type ToUi } from "./protocol"

figma.showUI(__html__, { width: 360, height: 420, themeColors: true, title: "Gora Export" })

const send = (m: ToUi) => figma.ui.postMessage(m)
const state = { cancelled: false, busy: false, countRun: 0 }

function announceSelection(): void {
  const sel = figma.currentPage.selection
  send({ type: "selection", names: sel.slice(0, 3).map((n) => n.name), total: sel.length, page: figma.currentPage.name })
}

async function recount(scope: ExportOptions["scope"]): Promise<void> {
  const run = ++state.countRun
  try {
    const counts: Counts = await countScope(figma, scope, () => run !== state.countRun)
    if (run === state.countRun) send({ type: "counts", scope, counts })
  } catch (e) { send({ type: "error", message: plain(e) }) }
}

function plain(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e)
  return /memory|too large|allocation/i.test(text) ? "Figma не хватило памяти. Выберите меньше: один кадр или одну страницу." : `Не получилось: ${text}`
}

async function doExport(options: ExportOptions, delivery: "send" | "file"): Promise<void> {
  if (state.busy) return
  state.busy = true
  state.cancelled = false
  try {
    const result = await runExport(figma, options, (phase, done, total) => send({ type: "progress", phase, done, total }), state)
    if (state.cancelled) { send({ type: "stopped" }); return }
    send({ type: "progress", phase: "pack", done: 0, total: 1 })
    send({ type: "result-begin", delivery, name: figma.root.name })
    const json = JSON.stringify(result.doc)
    for (let i = 0; i < json.length; i += LIMITS.chunkChars) send({ type: "result-doc", json: json.slice(i, i + LIMITS.chunkChars) })
    for (const img of result.images) send({ type: "result-blob", key: `img:${img.hash}`, mime: img.mime, bytes: img.bytes })
    for (const r of result.renders) send({ type: "result-blob", key: `render:${r.id}`, mime: "image/png", bytes: r.bytes })
    send({ type: "result-end", summary: result.summary })
  } catch (e) {
    if (state.cancelled) send({ type: "stopped" })
    else send({ type: "error", message: plain(e) })
  } finally {
    state.busy = false
  }
}

figma.ui.onmessage = (raw: ToCode) => {
  if (raw.type === "ready") {
    send({ type: "init", fileName: figma.root.name, editorType: figma.editorType })
    announceSelection()
    void recount(figma.currentPage.selection.length ? "selection" : "page")
  } else if (raw.type === "count") void recount(raw.scope)
  else if (raw.type === "export") void doExport(raw.options, raw.delivery)
  else if (raw.type === "cancel") { state.cancelled = true; state.countRun++; if (!state.busy) send({ type: "stopped" }) }
  else if (raw.type === "resize") figma.ui.resize(360, Math.min(640, Math.max(300, Math.ceil(raw.height))))
}

figma.on("selectionchange", announceSelection)
figma.on("currentpagechange", announceSelection)
figma.on("close", () => { state.cancelled = true })
