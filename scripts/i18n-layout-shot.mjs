// node i18n-shot.mjs <locale> <w> <h> [phone]   -> /qa/i18n-shots/<screen>-<loc>[-phone].png + report-<loc>[-phone].json
import { chromium } from "playwright-core"
import { readFileSync, writeFileSync, mkdirSync } from "node:fs"
const [loc, W, H, phoneFlag] = process.argv.slice(2)
const phone = phoneFlag === "phone"
const suffix = phone ? "-phone" : ""
const out = "/qa/i18n-shots"; mkdirSync(out, { recursive: true })
const token = JSON.parse(readFileSync("/qa/qa-device.json", "utf8")).token
const load = (l) => JSON.parse(readFileSync(`/qa/i18n-data/${l}.json`, "utf8"))
const en = load("en"), cur = loc === "en" ? en : load(loc)
const T = (k) => { const v = cur[k] ?? en[k]; return typeof v === "string" ? v : v?.other }
const browser = await chromium.launch()
const ctx = await browser.newContext({ viewport: { width: +W, height: +H }, locale: loc === "pt" ? "pt-PT" : loc, hasTouch: phone, isMobile: phone, deviceScaleFactor: phone ? 2 : 1 })
await ctx.addInitScript((l) => localStorage.setItem("gora:locale", JSON.stringify(l)), loc)
const page = await ctx.newPage(); page.setDefaultTimeout(5000)
page.on("pageerror", (e) => console.log("PAGEERROR", e.message.slice(0, 200)))
await page.goto(`http://127.0.0.1:5473/#token=${token}`)
await page.waitForTimeout(9000)

const detect = () => page.evaluate(() => {
  const vw = innerWidth, res = []
  const pathOf = (e) => { const p = []; for (let n = e; n && n !== document.body; n = n.parentElement) p.unshift(n.tagName.toLowerCase() + ":" + ([...n.parentElement.children].indexOf(n))); return p.join(">") }
  for (const e of document.body.querySelectorAll("*")) {
    if (e.closest("svg") || ["SCRIPT", "STYLE", "CANVAS"].includes(e.tagName)) continue
    const own = [...e.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim()).map((n) => n.textContent.trim()).join(" ")
    if (!own) continue
    if (!e.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue
    const r = e.getBoundingClientRect(); if (r.width === 0 || r.height === 0) continue
    const cs = getComputedStyle(e)
    const base = { sig: pathOf(e), text: own.slice(0, 70), tag: e.tagName.toLowerCase(), cls: String(e.className).slice(0, 60) }
    const hidden = /hidden|clip/.test(cs.overflowX) || cs.textOverflow === "ellipsis" || /hidden|clip/.test(cs.overflowY)
    if (e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0 && (cs.textOverflow === "ellipsis" || hidden)) res.push({ ...base, kind: cs.textOverflow === "ellipsis" ? "ellipsis" : "clipped-x", detail: `${e.scrollWidth}>${e.clientWidth}` })
    else if (e.scrollHeight > e.clientHeight + 2 && /hidden|clip/.test(cs.overflowY) && e.clientHeight > 0) res.push({ ...base, kind: "clipped-y", detail: `${e.scrollHeight}>${e.clientHeight}` })
    const scroller = (() => { for (let n = e.parentElement; n && n !== document.body; n = n.parentElement) { const o = getComputedStyle(n).overflowX; if ((o === "auto" || o === "scroll") && n.scrollWidth > n.clientWidth) return true } return false })()
    if ((r.right > vw + 1 || r.left < -1) && !scroller) res.push({ ...base, kind: "offscreen", detail: `${Math.round(r.left)}..${Math.round(r.right)} of ${vw}` })
    const interactive = e.closest("button,[role=button],[role=tab],a,[role=menuitem]")
    if (interactive === e) {
      const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.3
      const rg = document.createRange(); rg.selectNodeContents(e); const th = rg.getBoundingClientRect().height
      if (th > lh * 1.6) res.push({ ...base, kind: "button-wrap", detail: `text-h${Math.round(th)} lh${Math.round(lh)}` })
    }
  }
  const de = document.documentElement
  if (de.scrollWidth > vw + 1) res.push({ sig: "doc", text: "", kind: "page-hscroll", detail: `${de.scrollWidth}>${vw}` })
  return res
})
const report = {}
const shot = async (name) => { await page.waitForTimeout(1200); await page.screenshot({ path: `${out}/${name}-${loc}${suffix}.png` }); report[name] = await detect() }
const click = async (label, opts = {}) => { try { await page.getByText(label, { exact: true }).locator("visible=true").first().click(opts); await page.waitForTimeout(1600); return true } catch (e) { console.log("CLICK FAIL", label.slice(0, 40)); return false } }

await shot("1-hub")
if (phone) {
  await page.locator("button").locator("visible=true").first().click().catch(() => console.log("menu click fail")); await page.waitForTimeout(1500)
  await shot("1b-menu")
  if (await click(T("shell.mainSidebar.settings"))) await shot("2-settings")
  await page.keyboard.press("Escape")
  await page.locator("button").locator("visible=true").first().click().catch(() => {}); await page.waitForTimeout(1200)
  if (await click(T("shell.mainSidebar.board"))) await shot("3-board")
} else {
  await click("Code")
  if (await click(T("shell.mainSidebar.settings"))) {
    await click(T("settingsGeneral.appearanceTab.title"))
    await shot("2-settings")
    try {
      const sel = page.locator(`button[role=combobox][aria-label="${T("settingsGeneral.appearanceTab.language")}"]`).first()
      await sel.scrollIntoViewIfNeeded(); await sel.click(); await page.waitForTimeout(800)
      await shot("2b-language-select"); await page.keyboard.press("Escape")
    } catch (e) { console.log("LANG SELECT FAIL", e.message.slice(0, 100)) }
  }
  if (await click(T("shell.mainSidebar.board"))) await shot("3-board")
  if (await click("Витрина")) {
    await click("LIVE-A")
    await page.mouse.click(+W - 31, 28); await page.waitForTimeout(1500)
    const ch = T("macDock.dock.tab.changes") ?? T("chat.dock.changes")
    const cand = page.locator(`[aria-label="${ch}"],[title="${ch}"]`).locator("visible=true").first()
    if (await cand.count()) await cand.click().catch(() => {}); else await page.mouse.click(+W - 350, 28)
    await page.waitForTimeout(1500)
    await shot("4-project-changes")
  }
}
writeFileSync(`${out}/report-${loc}${suffix}.json`, JSON.stringify(report, null, 1))
console.log(loc + suffix, JSON.stringify(Object.fromEntries(Object.entries(report).map(([k, v]) => [k, v.length]))))
await browser.close()
