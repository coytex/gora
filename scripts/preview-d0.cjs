/**
 * D0 gate measurements for the preview host (docs/preview-host-d0.md).
 * Run:  electron scripts/preview-d0.cjs        (needs a display; on Linux: xvfb-run -a electron --no-sandbox scripts/preview-d0.cjs)
 * Prints one JSON object. Uses only a throwaway local http server and a throwaway user-data dir.
 */
const { app, BrowserWindow, webContents } = require("electron")
const http = require("node:http")
const { execFileSync } = require("node:child_process")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")

app.setPath("userData", fs.mkdtempSync(path.join(os.tmpdir(), "gora-d0-")))
const out = {}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const PAGE = `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><body style="margin:0">
<button id=a style="position:absolute;left:20px;top:100px;width:100px;height:40px">a</button>
<div id=b style="position:absolute;left:200px;top:300px;width:100px;height:100px;background:#ccc">b</div>
<script>
window.__ev=[]
window.__marker=1;addEventListener('pointerdown',e=>window.__ev.push({x:Math.round(e.clientX),y:Math.round(e.clientY),id:e.target.id}),true)
console.error('boom'); console.log('hello'); fetch('/missing'); fetch('/api',{headers:{Authorization:'Bearer x'}})
</script>`

async function main() {
  const server = http.createServer((req, res) => {
    if (req.url === "/" || req.url.startsWith("/?")) { res.setHeader("content-type", "text/html"); res.end(PAGE) }
    else if (req.url === "/api") { res.setHeader("set-cookie", "s=1"); res.end("{}") }
    else { res.statusCode = 404; res.end("no") }
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  const url = `http://127.0.0.1:${server.address().port}/`

  const win = new BrowserWindow({ width: 900, height: 1000, show: true, webPreferences: { webviewTag: true, contextIsolation: false } })
  const host = `<body style="margin:0"><div id=wrap style="position:absolute;left:0;top:0;width:390px;height:844px;transform-origin:0 0"><webview id=v src="${url}" partition="persist:d0" style="width:100%;height:100%"></webview></div>`
  const hostFile = path.join(app.getPath("userData"), "host.html")
  fs.writeFileSync(hostFile, host)
  await win.loadFile(hostFile)
  const hostEval = (code) => win.webContents.executeJavaScript(code)
  await hostEval(`new Promise(r=>{const v=document.getElementById('v');v.addEventListener('dom-ready',()=>r(v.getWebContentsId()),{once:true})})`).then((id) => (out.guestId = id))
  const wc = webContents.fromId(out.guestId)
  const guest = (code) => wc.executeJavaScript(code)
  const cdp = (m, p) => wc.debugger.sendCommand(m, p)
  let loads = 0
  wc.on("did-start-loading", () => loads++)
  await sleep(800)

  // M1: debugger attach + domain events
  const events = { console: 0, exception: 0, logEntry: 0, reqs: 0, resp: 0, failed: 0, headersSeen: [] }
  wc.debugger.on("message", (_e, method, p) => {
    if (method === "Runtime.consoleAPICalled") events.console++
    else if (method === "Runtime.exceptionThrown") events.exception++
    else if (method === "Log.entryAdded") events.logEntry++
    else if (method === "Network.requestWillBeSent") { events.reqs++; if (p.request.headers.Authorization) events.headersSeen.push("Authorization") }
    else if (method === "Network.responseReceived") { events.resp++; if (p.response.headers["set-cookie"] || p.response.headers["Set-Cookie"]) events.headersSeen.push("Set-Cookie") }
    else if (method === "Network.loadingFailed") events.failed++
  })
  const detaches = []
  wc.debugger.on("detach", (_e, reason) => detaches.push(reason))
  wc.debugger.attach("1.3")
  for (const d of ["Runtime", "Log", "Network", "Page", "DOM", "Overlay"]) await cdp(`${d}.enable`)
  wc.reload()
  await sleep(1200)
  out.m1_events = events
  out.m1_note = "raw CDP exposes Authorization / Set-Cookie headers: the host must filter them before buffering"

  // M2: device emulation inside the webview
  await cdp("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 3, mobile: true })
  await cdp("Emulation.setTouchEmulationEnabled", { enabled: true })
  await sleep(300)
  out.m2_emulation = await guest(`({iw:innerWidth,ih:innerHeight,dpr:devicePixelRatio,mq:matchMedia('(max-width:400px)').matches,touch:'ontouchstart' in window})`)
  await cdp("Emulation.setTouchEmulationEnabled", { enabled: false })

  // M3: Overlay.setInspectMode through CDP-dispatched mouse (viewport coordinates)
  async function inspectAt(x, y) {
    return new Promise(async (resolve) => {
      let done = false
      const onMsg = async (_e, method, p) => {
        if (method === "Overlay.inspectNodeRequested" && !done) {
          done = true
          wc.debugger.removeListener("message", onMsg)
          try { const n = await cdp("DOM.describeNode", { backendNodeId: p.backendNodeId }); resolve(n.node.attributes ? n.node.attributes[n.node.attributes.indexOf("id") + 1] : n.node.nodeName) } catch (e) { resolve("err:" + e.message) }
        }
      }
      wc.debugger.on("message", onMsg)
      await cdp("Overlay.setInspectMode", { mode: "searchForNode", highlightConfig: { contentColor: { r: 0, g: 52, b: 255, a: 0.2 } } })
      await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x, y })
      await cdp("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 })
      await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 })
      setTimeout(() => { if (!done) { done = true; wc.debugger.removeListener("message", onMsg); resolve("timeout") } }, 1500)
    })
  }
  out.m3_inspect_cdp_100 = await inspectAt(50, 110)
  await cdp("Overlay.setInspectMode", { mode: "none", highlightConfig: {} })

  // M4: real host input (what the owner's mouse does) through CSS transform scale
  const osClick = (hx, hy) => {
    const b = win.getContentBounds()
    try { execFileSync("xdotool", ["mousemove", String(b.x + hx), String(b.y + hy), "click", "1"]) } catch (e) { out.xdotool_error = String(e.message).slice(0, 120) }
  }
  async function realClick(hx, hy) {
    await guest(`window.__ev.length=0`)
    osClick(hx, hy)
    await sleep(250)
    return guest(`window.__ev.slice()`)
  }
  out.m4_real_click_100 = await realClick(50, 110)
  await hostEval(`document.getElementById('wrap').style.transform='scale(0.5)'`)
  await sleep(300)
  out.m4_real_click_transform_50 = await realClick(25, 55)
  // inspect through real input under transform: the overlay must resolve the same element
  const insp = new Promise((resolve) => {
    const t = setTimeout(() => resolve("timeout"), 2000)
    const on = async (_e, m, p) => { if (m === "Overlay.inspectNodeRequested") { clearTimeout(t); wc.debugger.removeListener("message", on); const n = await cdp("DOM.describeNode", { backendNodeId: p.backendNodeId }); resolve(n.node.attributes[n.node.attributes.indexOf("id") + 1]) } }
    wc.debugger.on("message", on)
  })
  await cdp("Overlay.setInspectMode", { mode: "searchForNode", highlightConfig: { contentColor: { r: 0, g: 52, b: 255, a: 0.2 } } })
  osClick(25, 55)
  out.m4_real_inspect_transform_50 = await insp
  await cdp("Overlay.setInspectMode", { mode: "none", highlightConfig: {} })
  await hostEval(`document.getElementById('wrap').style.transform=''`)

  // M5: setZoomFactor with the same emulation
  wc.setZoomFactor(0.5)
  await sleep(300)
  out.m5_zoom_050 = await guest(`({iw:innerWidth,ih:innerHeight,dpr:devicePixelRatio,zl:Math.round(outerWidth)})`)
  out.m5_real_click_zoom_50 = await realClick(25, 55)
  out.m5_inspect_cdp_zoom_50 = await inspectAt(50, 110)
  await cdp("Overlay.setInspectMode", { mode: "none", highlightConfig: {} })
  wc.setZoomFactor(1)

  // M6: Emulation.setDeviceMetricsOverride scale parameter
  await cdp("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 3, mobile: true, scale: 0.5 })
  await sleep(300)
  out.m6_emulation_scale_050 = await guest(`({iw:innerWidth,ih:innerHeight,vv:visualViewport&&visualViewport.scale})`)
  await cdp("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 3, mobile: true })

  // M7: DevTools + debugger coexistence
  loads = 0
  const before = detaches.length
  wc.openDevTools({ mode: "detach" })
  await sleep(1500)
  let after = "ok"
  try { await cdp("Runtime.evaluate", { expression: "1+1" }) } catch (e) { after = "error: " + e.message }
  out.m7_devtools = { detachesDuringOpen: detaches.slice(before), cdpAfterOpen: after, attachedAfter: wc.debugger.isAttached() }
  wc.closeDevTools()
  await sleep(800)
  let reattach = "ok"
  try { if (!wc.debugger.isAttached()) wc.debugger.attach("1.3"); await cdp("Runtime.evaluate", { expression: "1+1" }) } catch (e) { reattach = "error: " + e.message }
  out.m7_devtools.reattachAfterClose = reattach

  // M8: did-start-loading while the frame is resized / hidden / moved / reparented
  loads = 0
  await hostEval(`(()=>{const w=document.getElementById('wrap');w.style.width='600px';w.style.height='500px'})()`); await sleep(300)
  await hostEval(`document.getElementById('wrap').style.display='none'`); await sleep(300)
  await hostEval(`document.getElementById('wrap').style.display=''`); await sleep(300)
  await hostEval(`document.getElementById('wrap').style.left='120px'`); await sleep(300)
  out.m8_loads_after_resize_hide_move = loads
  loads = 0
  await hostEval(`(()=>{const w=document.getElementById('wrap');const p=document.createElement('div');document.body.appendChild(p);p.appendChild(w)})()`); await sleep(1200)
  out.m8_loads_after_reparent = loads
  out.m8_marker_after_reparent = await guest(`window.__marker===1`).catch((e) => "err:" + e.message)

  out.contentBounds = win.getContentBounds()
  out.versions = { electron: process.versions.electron, chrome: process.versions.chrome, platform: process.platform }
  console.log("D0_RESULT " + JSON.stringify(out))
  server.close()
  app.exit(0)
}
app.whenReady().then(() => main().catch((e) => { console.log("D0_FAIL " + (e && e.stack || e)); app.exit(1) }))
setTimeout(() => { console.log("D0_TIMEOUT " + JSON.stringify(out)); app.exit(2) }, 90000)
