/*
 * Which clickable things lie under the window's drag region?
 *
 * On macOS a `-webkit-app-region: drag` rectangle swallows clicks. Chromium builds the region from the boxes of ALL
 * elements that declare drag / no-drag, in document order (drag adds its rect, no-drag subtracts it), whether or not
 * the element is visible or on top. This script does the same on any platform and lists every visible interactive
 * element whose centre lies inside the resulting region, so a header that is mounted but hidden cannot silently eat the
 * clicks of the right dock.
 *
 * Run it in the page (DevTools, or through CDP in the seat):
 *   node cdp.js "$(cat scripts/drag-region-check.js)"
 * The expression returns { swallowed, windowButtons, drag, runs }. `swallowed` (clickable things under the drag region) must be
 * empty, and every `windowButtons` entry (the app's own macOS window controls) must be `clickable`.
 */
(() => {
  const ops = []
  for (const el of document.querySelectorAll("*")) {
    const cs = getComputedStyle(el)
    const region = cs.webkitAppRegion
    if (region !== "drag" && region !== "no-drag") continue
    if (cs.display === "none") continue
    const r = el.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0) continue
    ops.push({ el, drag: region === "drag", x1: r.left, y1: r.top, x2: r.right, y2: r.bottom })
  }
  const dragAt = (x, y) => {
    let drag = false
    for (const op of ops) if (x >= op.x1 && x < op.x2 && y >= op.y1 && y < op.y2) drag = op.drag
    return drag
  }
  const name = (el) => {
    const id = el.getAttribute("data-testid") || el.getAttribute("aria-label") || el.getAttribute("data-dock-tab") || (el.textContent || "").trim().slice(0, 24)
    return `${el.tagName.toLowerCase()}${el.className && typeof el.className === "string" ? "." + el.className.split(/\s+/).filter(Boolean).slice(0, 2).join(".") : ""}${id ? " «" + id + "»" : ""}`
  }
  const INTERACTIVE = 'button, a[href], input, textarea, select, [role="tab"], [role="button"], [role="menuitem"], [contenteditable="true"]'
  const swallowed = []
  for (const el of document.querySelectorAll(INTERACTIVE)) {
    const r = el.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0) continue
    if (el.checkVisibility && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue
    const x = r.left + r.width / 2
    const y = r.top + r.height / 2
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue
    const top = document.elementFromPoint(x, y)
    if (!top || !(el.contains(top) || top.contains(el))) continue // covered by something else: not clickable anyway
    if (dragAt(x, y)) swallowed.push({ el: name(el), x: Math.round(x), y: Math.round(y) })
  }
  const drag = ops
    .filter((op) => op.drag)
    .map((op) => ({ el: name(op.el), x: Math.round(op.x1), y: Math.round(op.y1), w: Math.round(op.x2 - op.x1), h: Math.round(op.y2 - op.y1) }))
  // Where the window can be dragged from: runs of the region along the rows y=12 (lights row) and y=56 (below the headers' first line)
  const runs = {}
  for (const y of [12, 56]) {
    const list = []
    let start = null
    for (let x = 0; x <= innerWidth; x += 4) {
      const on = x < innerWidth && dragAt(x, y)
      if (on && start === null) start = x
      if (!on && start !== null) { list.push([start, x]); start = null }
    }
    runs["y=" + y] = list
  }
  // The window controls (macOS chrome) must be clickable: not inside any drag box
  const windowButtons = [...document.querySelectorAll("[data-window-controls] button")].map((el) => {
    const r = el.getBoundingClientRect()
    const x = r.left + r.width / 2
    const y = r.top + r.height / 2
    const top = document.elementFromPoint(x, y)
    return { el: el.getAttribute("aria-label"), x: Math.round(x), y: Math.round(y), w: Math.round(r.width), h: Math.round(r.height), clickable: !dragAt(x, y) && !!top && el.contains(top) }
  })
  return JSON.stringify({ swallowed, windowButtons, drag, runs })
})()
