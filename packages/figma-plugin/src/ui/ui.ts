/** The plugin's UI half (runs in Figma's iframe): the form, the progress, the two deliveries. Text is Russian by design. */
import { assembleParts, fileNameFor } from "../bundle"
import { CODE_HEADER, GORA_PORTS, RECEIVER_BASE, type Counts, type ExportSummary, type Phase, type Scope, type ToCode, type ToUi } from "../protocol"

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const post = (m: ToCode) => parent.postMessage({ pluginMessage: m }, "*")

const PHASES: Record<Phase, string> = { count: "Считаю", variables: "Читаю переменные", nodes: "Читаю слои", components: "Беру компоненты", styles: "Беру стили", images: "Достаю картинки", renders: "Рисую кадры в PNG", pack: "Собираю файл" }
const GORA_HINT = "В Gora: «Схема» → значок «Импорт из Figma» → «Показать код»."
const ui = {
  scope: "page" as Scope, delivery: "send" as "send" | "file", busy: false, stopping: false,
  doc: [] as string[], blobs: new Map<string, Uint8Array>(), name: "figma",
  selection: [] as string[], selectionTotal: 0, page: "",
  /** The assembled file, kept after a failed send so the owner can retry or save it instead of exporting again. */
  kept: null as { parts: string[]; summary: ExportSummary } | null,
  abort: null as AbortController | null,
  /** Counts starts and stops: an export that was stopped while Gora was still being checked must not begin. */
  run: 0,
}

const plural = (n: number, one: string, few: string, many: string) => { const m = n % 100, d = n % 10; return m > 10 && m < 15 ? many : d === 1 ? one : d >= 2 && d <= 4 ? few : many }
const mb = (n: number) => (n / 1048576 >= 10 ? Math.round(n / 1048576) : Math.round(n / 104857.6) / 10)

function message(text: string, kind: "" | "err" | "ok" = ""): void {
  const el = $("message")
  el.hidden = !text
  el.textContent = text
  el.className = `message ${kind}`
}

function setBusy(busy: boolean): void {
  ui.busy = busy
  if (!busy) ui.stopping = false
  for (const id of ["send", "save", "code", "renders"]) ($(id) as HTMLButtonElement | HTMLInputElement).disabled = busy
  for (const b of document.querySelectorAll<HTMLButtonElement>("#scope button")) b.disabled = busy
  ;($("stop") as HTMLButtonElement).hidden = false
  $("progress").hidden = !busy
  if (busy) ($("bar") as HTMLElement).style.width = "3%"
}

function showScope(): void {
  for (const b of document.querySelectorAll<HTMLButtonElement>("#scope button")) b.setAttribute("aria-selected", String(b.dataset.scope === ui.scope))
  const more = ui.selectionTotal - ui.selection.length
  const note = ui.scope === "selection" ? (ui.selection.length ? `Выделено: ${ui.selection.join(", ")}${more > 0 ? ` и ещё ${more}` : ""}` : "Ничего не выделено: выделите кадры на странице") : ui.scope === "page" ? `Страница «${ui.page}»` : "Все страницы файла. В большом файле это дольше"
  $("scope-note").textContent = note
}

function showCounts(c: Counts | null): void {
  $("counts").classList.toggle("loading", !c)
  if (!c) return
  $("c-frames").textContent = String(c.frames)
  $("c-components").textContent = String(c.components)
  $("c-images").textContent = String(c.images)
  $("c-variables").textContent = String(c.variables)
  $("l-frames").textContent = plural(c.frames, "кадр", "кадра", "кадров")
  $("l-components").textContent = plural(c.components, "компонент", "компонента", "компонентов")
  $("l-images").textContent = plural(c.images, "картинка", "картинки", "картинок")
  $("l-variables").textContent = plural(c.variables, "переменная", "переменные", "переменных")
  if (c.truncated) message("В выгрузке слишком много слоёв: часть не войдёт. Выберите меньше.", "err")
}

function chooseScope(scope: Scope): void {
  ui.scope = scope
  showScope()
  showCounts(null)
  post({ type: "count", scope })
}

async function start(delivery: "send" | "file"): Promise<void> {
  if (ui.busy) return
  if (delivery === "send" && !/^[A-Z0-9]{4}-?[A-Z0-9]{4}$/.test(code())) { message(`Введите код из Gora: восемь знаков, например K7M2-Q9PX. ${GORA_HINT}`, "err"); $("code").focus(); return }
  if (ui.scope === "selection" && !ui.selection.length) { message("Выделите на странице кадры, которые нужно выгрузить, или выберите «Страница».", "err"); return }
  message("")
  clearKept()
  ui.delivery = delivery
  const run = ++ui.run
  setBusy(true)
  if (delivery === "send") {
    // Check Gora and the code first: a wrong code must not show up only after minutes of export.
    $("phase").textContent = "Проверяю связь с Gora"
    ;($("bar") as HTMLElement).style.width = "3%"
    try { await findGora() } catch (e) { setBusy(false); message(e instanceof Error ? e.message : "Не получилось связаться с Gora.", "err"); return }
    if (run !== ui.run) return
  }
  post({ type: "export", options: { scope: ui.scope, renders: ($("renders") as HTMLInputElement).checked }, delivery })
}

const code = () => ($("code") as HTMLInputElement).value.trim().toUpperCase().replace("-", "")
const showKept = (on: boolean) => { $("retry").hidden = !on }
function clearKept(): void { ui.kept = null; showKept(false) }

type Ping = { base: string; codeOk: boolean }

/** Finds Gora's receiver (the port and the host that answer) and asks whether the code fits. A wrong code counts against Gora's five tries. */
async function ping(port: number): Promise<Ping | null> {
  for (const host of ["127.0.0.1", "localhost"]) {
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), 1500)
    try {
      const r = await fetch(`http://${host}:${port}${RECEIVER_BASE}/ping`, { signal: ctl.signal, headers: { [CODE_HEADER]: code() } })
      const body = (await r.json()) as { app?: string; codeOk?: boolean }
      if (r.ok && body.app === "gora") return { base: `http://${host}:${port}`, codeOk: body.codeOk === true }
    } catch { /* try the next */ } finally { clearTimeout(timer) }
  }
  return null
}

async function findGora(): Promise<string> {
  for (const port of GORA_PORTS) {
    const found = await ping(port)
    if (!found) continue
    if (!found.codeOk) throw new Error("Код не подошёл или уже использован. Возьмите новый код в Gora. " + GORA_HINT)
    return found.base
  }
  throw new Error(`Gora не отвечает. Откройте Gora и покажите код. ${GORA_HINT}`)
}

async function deliverToGora(parts: string[], summary: ExportSummary): Promise<void> {
  const base = await findGora()
  const body = new Blob(parts, { type: "application/json" })
  $("phase").textContent = `Отправляю в Gora, ${mb(body.size)} МБ`
  ui.abort = new AbortController()
  let r: Response
  try { r = await fetch(`${base}${RECEIVER_BASE}/upload`, { method: "POST", signal: ui.abort.signal, headers: { "content-type": "application/json", [CODE_HEADER]: code() }, body }) } catch { throw new Error(ui.stopping ? "Остановлено." : "Связь с Gora оборвалась. Проверьте, что окно с кодом в Gora ещё открыто.") } finally { ui.abort = null }
  if (r.status === 401 || r.status === 403) throw new Error("Код не подошёл или уже использован. Возьмите новый код в Gora. " + GORA_HINT)
  if (r.status === 413) throw new Error(`Файл слишком большой для Gora (${mb(body.size)} МБ). Выберите меньше кадров или уберите PNG.`)
  if (!r.ok) { let why = ""; try { why = ((await r.json()) as { error?: string }).error ?? "" } catch { /* no body */ } throw new Error(`Gora не приняла файл${why ? `: ${why}` : "."}`) }
  const f = summary.counts.frames
  message(`Готово. Gora получила ${f} ${plural(f, "кадр", "кадра", "кадров")} и ${summary.images} ${plural(summary.images, "картинку", "картинки", "картинок")}. Макет лежит в папке импорта проекта. Открыть его на холсте можно будет после обновления «Схемы».`, "ok")
}

function download(parts: string[], name: string): void {
  const url = URL.createObjectURL(new Blob(parts, { type: "application/json" }))
  const a = document.createElement("a")
  a.href = url
  a.download = fileNameFor(name)
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

async function finish(summary: ExportSummary): Promise<void> {
  let ok = false
  try {
    const parts = assembleParts(ui.doc.join(""), ui.blobs)
    ui.doc = []
    ui.blobs = new Map()
    ui.kept = { parts, summary }
    if (ui.delivery === "file") {
      download(parts, ui.name)
      const size = parts.reduce((n, p) => n + p.length, 0)
      message(`Файл сохранён (${mb(size)} МБ). Открыть его в Gora пока нельзя: импорт файла появится вместе с обновлением «Схемы». Чтобы передать макет сейчас, отправьте его кодом.`, "ok")
    } else await deliverToGora(parts, summary)
    ok = true
    if (summary.warnings.length) message(`${$("message").textContent}\n\nЗамечания (${summary.warnings.length}): ${summary.warnings.slice(0, 3).join("; ")}`, "ok")
  } catch (e) {
    message(e instanceof Error ? e.message : "Не получилось отправить.", "err")
    showKept(ui.delivery === "send")
  } finally {
    ui.doc = []
    ui.blobs = new Map()
    if (ok) ui.kept = null
    setBusy(false)
  }
}

window.onmessage = (event: MessageEvent) => {
  const m = event.data?.pluginMessage as ToUi | undefined
  if (!m) return
  switch (m.type) {
    case "init": $("file").textContent = m.fileName; break
    case "selection": ui.selection = m.names; ui.selectionTotal = m.total; ui.page = m.page; showScope(); break
    case "counts": if (m.scope === ui.scope) showCounts(m.counts); break
    case "progress": {
      $("phase").textContent = `${PHASES[m.phase]}${m.total ? `: ${m.done} из ${m.total}` : m.done ? `: ${m.done}` : ""}`
      const order: Phase[] = ["variables", "nodes", "components", "styles", "images", "renders", "pack"]
      const base = (order.indexOf(m.phase) / order.length) * 100
      ;($("bar") as HTMLElement).style.width = `${Math.min(97, Math.max(3, base + (m.total ? (m.done / m.total) * (100 / order.length) : 0)))}%`
      break
    }
    case "result-begin": ui.doc = []; ui.blobs = new Map(); ui.name = m.name; break
    case "result-doc": ui.doc.push(m.json); break
    case "result-blob": ui.blobs.set(m.key, m.bytes); break
    case "result-end": void finish(m.summary); break
    case "error": setBusy(false); message(m.message, "err"); break
    case "stopped": setBusy(false); message("Остановлено."); break
  }
}

for (const b of document.querySelectorAll<HTMLButtonElement>("#scope button")) b.onclick = () => chooseScope(b.dataset.scope as Scope)
$("code").oninput = () => { const el = $("code") as HTMLInputElement; const up = el.value.toUpperCase(); if (up !== el.value) el.value = up }
$("send").onclick = () => void start("send")
$("save").onclick = () => void start("file")
$("again").onclick = () => {
  const kept = ui.kept
  if (!kept || ui.busy) return
  message("")
  showKept(false)
  ui.delivery = "send"
  setBusy(true)
  $("phase").textContent = "Проверяю связь с Gora"
  void finishKept(kept)
}
async function finishKept(kept: { parts: string[]; summary: ExportSummary }): Promise<void> {
  try { await deliverToGora(kept.parts, kept.summary); ui.kept = null } catch (e) { message(e instanceof Error ? e.message : "Не получилось отправить.", "err"); showKept(true) } finally { setBusy(false) }
}
$("keep").onclick = () => { if (ui.kept) { download(ui.kept.parts, ui.name); message("Файл сохранён. Открыть его в Gora пока нельзя: импорт файла появится вместе с обновлением «Схемы».", "ok") } }
$("stop").onclick = () => {
  ui.stopping = true
  ui.run++
  ;($("stop") as HTMLButtonElement).hidden = true
  $("phase").textContent = "Останавливаю…"
  if (ui.abort) { ui.abort.abort(); return }
  post({ type: "cancel" })
}
// the window follows its content, so there is no empty space under the form
new ResizeObserver(() => post({ type: "resize", height: document.getElementById("app")!.scrollHeight })).observe($("app"))
showScope()
showCounts(null)
post({ type: "ready" })
