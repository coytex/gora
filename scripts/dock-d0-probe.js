/*
 * D0 probe for the free dock layout. Paste into the DevTools console of the Gora window (a project chat with the
 * «Превью» tab open and a page loaded in it), then:
 *
 *   __dockProbe.start()   // drag tabs between groups, split groups, drag sashes, resize the window
 *   __dockProbe.stop()    // prints the report
 *
 * Pass: reloads = 0; worst frame desync <= 1 px; fps >= 50 while resizing. Reads only, changes nothing.
 */
;(() => {
  const webview = () => document.querySelector("webview")
  const slot = () => document.querySelector("[data-dock-panel=preview]")
  let state = null

  function rectOf(el) {
    const r = el.getBoundingClientRect()
    return { x: r.left, y: r.top, w: r.width, h: r.height }
  }

  window.__dockProbe = {
    start() {
      const wv = webview()
      if (!wv) return console.warn("no <webview> in the page: open «Превью» first")
      state = { reloads: 0, frames: 0, worst: 0, samples: 0, t0: performance.now(), raf: 0 }
      const onLoad = () => state && state.reloads++
      wv.addEventListener("did-start-loading", onLoad)
      state.off = () => wv.removeEventListener("did-start-loading", onLoad)
      const tick = () => {
        if (!state) return
        state.frames++
        const s = slot()
        if (s && wv.offsetParent !== null) {
          const a = rectOf(wv.parentElement || wv)
          const b = rectOf(s)
          // the node follows the slot: compare the node's box with the slot's box
          const d = Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.w - b.w), Math.abs(a.h - b.h))
          state.worst = Math.max(state.worst, d)
          state.samples++
        }
        state.raf = requestAnimationFrame(tick)
      }
      state.raf = requestAnimationFrame(tick)
      console.log("[dock probe] running: drag tabs and sashes now, then __dockProbe.stop()")
    },
    stop() {
      if (!state) return
      cancelAnimationFrame(state.raf)
      state.off()
      const seconds = (performance.now() - state.t0) / 1000
      const report = {
        seconds: Math.round(seconds * 10) / 10,
        fps: Math.round(state.frames / seconds),
        guestReloads: state.reloads,
        worstDesyncPx: Math.round(state.worst * 10) / 10,
        samples: state.samples,
        pass: state.reloads === 0 && state.worst <= 1,
      }
      state = null
      console.table(report)
      return report
    },
  }
  console.log("[dock probe] ready: __dockProbe.start()")
})()
