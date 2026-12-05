/**
 * HTML of a deck, drawn from the layout primitives. Three modes: `viewer` (all slides, scaled to the window, arrows,
 * thumbnail strip, full screen), `print` (one slide per page, for PDF) and `single` (one slide at exactly 1280x720,
 * for a PNG). The page runs in a sandboxed iframe or a script-less headless browser: images are data: URIs, no network.
 */
import type { Deck } from "./schema"
import { mix, resolveTheme, type ThemeTokens } from "./schema"
import { layoutDeck, CANVAS_H, CANVAS_W, type ChartPrim, type Primitive, type SlideLayout, type TablePrim, type TextPrim } from "./layouts"

export const DECK_CSP = "default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'"

export function esc(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!)
}

const px = (n: number) => `${Math.round(n * 100) / 100}px`
const FONT = `'PT Sans',Arial,'Liberation Sans','DejaVu Sans',sans-serif`

function num(v: number): string {
  const r = Math.round(v * 100) / 100
  return Math.abs(r) >= 10000 ? r.toLocaleString("en-US").replace(/,/g, " ") : String(r)
}

function niceMax(max: number): number {
  if (max <= 0) return 1
  const exp = Math.pow(10, Math.floor(Math.log10(max)))
  for (const m of [1, 2, 2.5, 5, 10]) if (m * exp >= max) return m * exp
  return 10 * exp
}

function clip(text: string, chars: number): string {
  return text.length > chars ? `${text.slice(0, Math.max(1, chars - 1))}…` : text
}

export function chartSvg(c: ChartPrim): string {
  const { w, h, size } = c
  const legend = c.series.length > 1 && c.type !== "pie"
  const top = legend ? 40 : 16
  const out: string[] = []
  const text = (x: number, y: number, s: string, o: { anchor?: string; fill?: string; size?: number; bold?: boolean } = {}) =>
    out.push(`<text x="${x}" y="${y}" font-size="${o.size ?? size}" fill="${o.fill ?? c.muted}" text-anchor="${o.anchor ?? "start"}"${o.bold ? ' font-weight="700"' : ""}>${esc(s)}</text>`)
  const color = (i: number) => (i < c.colors.length ? c.colors[i]! : mix(c.colors[i % c.colors.length]!, "#FFFFFF", 0.3 * Math.floor(i / c.colors.length)))
  if (legend) {
    let lx = 64
    c.series.forEach((s, i) => {
      out.push(`<rect x="${lx}" y="10" width="14" height="14" rx="3" fill="${color(i)}"/>`)
      text(lx + 22, 22, s.name, { fill: c.fg })
      lx += 40 + s.name.length * size * 0.55
    })
  }
  if (c.type === "pie") {
    const values = c.series[0]!.values.map((v) => Math.max(0, v))
    const total = values.reduce((a, v) => a + v, 0) || 1
    const r = Math.min(h / 2 - 16, w / 3)
    const cx = r + 24
    const cy = h / 2
    let angle = -Math.PI / 2
    values.forEach((v, i) => {
      const a2 = angle + (v / total) * Math.PI * 2
      if (v / total >= 0.9999) out.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${color(i)}"/>`)
      else if (v > 0) {
        const [x1, y1, x2, y2] = [cx + r * Math.cos(angle), cy + r * Math.sin(angle), cx + r * Math.cos(a2), cy + r * Math.sin(a2)]
        out.push(`<path d="M${cx} ${cy} L${x1.toFixed(1)} ${y1.toFixed(1)} A${r} ${r} 0 ${a2 - angle > Math.PI ? 1 : 0} 1 ${x2.toFixed(1)} ${y2.toFixed(1)} Z" fill="${color(i)}" stroke="${c.grid}" stroke-width="0"/>`)
      }
      angle = a2
    })
    const rowH = Math.min(40, (h - 32) / values.length)
    const lx = cx + r + 56
    values.forEach((v, i) => {
      const y = h / 2 - (values.length * rowH) / 2 + i * rowH + rowH / 2
      out.push(`<rect x="${lx}" y="${y - 8}" width="16" height="16" rx="4" fill="${color(i)}"/>`)
      text(lx + 28, y + size * 0.35, `${clip(c.categories[i] ?? "", 28)}  ${Math.round((v / total) * 100)}%  (${num(v)}${c.unit ? " " + c.unit : ""})`, { fill: c.fg })
    })
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" font-family="${FONT}">${out.join("")}</svg>`
  }
  const left = 72
  const bottom = 48
  const plotW = w - left - 16
  const plotH = h - top - bottom
  const max = niceMax(Math.max(0, ...c.series.flatMap((s) => s.values)))
  const min = Math.min(0, ...c.series.flatMap((s) => s.values))
  const lo = min < 0 ? -niceMax(-min) : 0
  const y = (v: number) => top + plotH - ((v - lo) / (max - lo)) * plotH
  for (let i = 0; i <= 4; i++) {
    const v = lo + ((max - lo) * i) / 4
    out.push(`<line x1="${left}" y1="${y(v)}" x2="${w - 16}" y2="${y(v)}" stroke="${c.grid}" stroke-width="1"/>`)
    text(left - 10, y(v) + size * 0.35, num(v), { anchor: "end", size: size - 2 })
  }
  const n = c.categories.length
  const group = plotW / n
  const labelChars = Math.max(3, Math.floor(group / (size * 0.52)))
  c.categories.forEach((cat, i) => text(left + group * i + group / 2, h - bottom + size + 8, clip(cat, labelChars), { anchor: "middle", size: size - 1, fill: c.fg }))
  const showValues = c.series.length * n <= 18
  if (c.type === "bar") {
    const bw = Math.min(64, (group * 0.72) / c.series.length)
    c.series.forEach((s, k) => s.values.forEach((v, i) => {
      const x = left + group * i + (group - bw * c.series.length) / 2 + bw * k
      const y0 = y(Math.max(0, lo))
      const yy = y(v)
      out.push(`<rect x="${x.toFixed(1)}" y="${Math.min(yy, y0).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(1, Math.abs(y0 - yy)).toFixed(1)}" rx="4" fill="${color(k)}"/>`)
      if (showValues) text(x + bw / 2, (v >= 0 ? yy - 8 : yy + size + 4), num(v), { anchor: "middle", size: size - 3, fill: c.fg })
    }))
  } else {
    c.series.forEach((s, k) => {
      const pts = s.values.map((v, i) => [left + group * i + group / 2, y(v)] as const)
      out.push(`<polyline fill="none" stroke="${color(k)}" stroke-width="4" stroke-linejoin="round" stroke-linecap="round" points="${pts.map(([px_, py]) => `${px_.toFixed(1)},${py.toFixed(1)}`).join(" ")}"/>`)
      pts.forEach(([px_, py], i) => {
        out.push(`<circle cx="${px_.toFixed(1)}" cy="${py.toFixed(1)}" r="5.5" fill="${color(k)}"/>`)
        if (showValues) text(px_, py - 12, num(s.values[i]!), { anchor: "middle", size: size - 3, fill: c.fg })
      })
    })
  }
  if (c.unit) text(w - 16, 22, c.unit, { anchor: "end", size: size - 2 })
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" font-family="${FONT}">${out.join("")}</svg>`
}

function textHtml(p: TextPrim): string {
  const justify = p.valign === "top" ? "flex-start" : p.valign === "middle" ? "center" : "flex-end"
  const style = `left:${px(p.x)};top:${px(p.y)};width:${px(p.w)};height:${px(p.h)};display:flex;flex-direction:column;justify-content:${justify};font-size:${px(p.size)};line-height:${p.lh};color:${p.color};font-weight:${p.bold ? 700 : 400};text-align:${p.align};--bc:${p.color}`
  const paras = p.paras.map((para) => {
    const runs = para.runs.map((r) => (r.bold && !p.bold ? `<b>${esc(r.text)}</b>` : esc(r.text))).join("")
    return `<p${para.bullet ? ' class="b"' : ""} style="margin:0 0 ${px(p.gap)}">${runs}</p>`
  }).join("")
  return `<div class="t" style="${style}">${paras}</div>`
}

function tableHtml(p: TablePrim): string {
  const cols = p.colW.map((w) => `<col style="width:${px(w)}">`).join("")
  const head = `<tr style="height:${px(p.rowH)}">${p.header.map((c) => `<th style="background:${p.headFill};color:${p.headColor}">${esc(c)}</th>`).join("")}</tr>`
  const body = p.rows.map((row, i) => `<tr style="height:${px(p.rowH)};background:${i % 2 ? p.stripe : "transparent"}">${row.map((c) => `<td style="border-bottom:1px solid ${p.border}">${esc(c)}</td>`).join("")}</tr>`).join("")
  return `<table class="tb" style="left:${px(p.x)};top:${px(p.y)};width:${px(p.w)};font-size:${px(p.size)};color:${p.fg}"><colgroup>${cols}</colgroup>${head}${body}</table>`
}

export function primitiveHtml(p: Primitive): string {
  switch (p.t) {
    case "text": return textHtml(p)
    case "rect": {
      const r = p.radius === "full" ? "50%" : px(p.radius ?? 0)
      return `<div style="left:${px(p.x)};top:${px(p.y)};width:${px(p.w)};height:${px(p.h)};border-radius:${r};${p.fill ? `background:${p.fill};` : ""}${p.stroke ? `border:1px solid ${p.stroke};` : ""}"></div>`
    }
    case "line": return `<div style="left:${px(p.x)};top:${px(p.y - p.width / 2)};width:${px(p.w)};height:${px(p.width)};background:${p.color}"></div>`
    case "image": return `<img src="${esc(p.src)}" alt="${esc(p.alt)}" style="left:${px(p.x)};top:${px(p.y)};width:${px(p.w)};height:${px(p.h)};object-fit:${p.fit};border-radius:12px">`
    case "table": return tableHtml(p)
    case "chart": return `<div style="left:${px(p.x)};top:${px(p.y)};width:${px(p.w)};height:${px(p.h)}">${chartSvg(p)}</div>`
  }
}

function slideHtml(l: SlideLayout, index: number): string {
  return `<section class="slide" data-i="${index}" style="background:${l.bg}">${l.prims.map(primitiveHtml).join("")}</section>`
}

export interface RenderOptions {
  mode: "viewer" | "print" | "single" | "thumb"
  /** Slide index for `single` and `thumb`. */
  slide?: number
  /** `@font-face` CSS (base64) of PT Sans; without it the system sans-serif is used. */
  fontCss?: string
  /** Show this preset instead of the deck's own (the card's theme switch). */
  preset?: "gora-light" | "gora-dark" | "paper"
  /** Tokens from the project design (already resolved), overriding the preset colours. */
  tokens?: ThemeTokens
}

const BASE_CSS = `*{box-sizing:border-box}html,body{margin:0;padding:0}.slide{position:relative;width:${CANVAS_W}px;height:${CANVAS_H}px;overflow:hidden;font-family:${FONT};-webkit-font-smoothing:antialiased}.slide>*{position:absolute}.t p.b{position:relative;padding-left:.9em}.t p.b::before{content:"";position:absolute;left:.12em;top:.5em;width:.32em;height:.32em;border-radius:50%;background:var(--bc)}.t p:last-child{margin-bottom:0!important}.t b{font-weight:700}.tb{position:absolute;border-collapse:collapse;table-layout:fixed}.tb th,.tb td{padding:0 12px;text-align:left;vertical-align:middle;overflow:hidden}.tb th{font-weight:700}img{display:block}`

const VIEWER_CSS = `html,body{height:100%;overflow:hidden}body{display:flex;flex-direction:column;background:var(--page);color:var(--ink);font-family:${FONT}}#stage{flex:1;min-height:0;position:relative;overflow:hidden}#stage .slide{position:absolute;left:0;top:0;transform-origin:0 0;display:none;box-shadow:0 2px 16px rgba(0,0,0,.18)}#stage .slide.on{display:block}#bar{display:flex;align-items:center;gap:8px;padding:6px 10px;border-top:1px solid var(--line)}#strip{flex:1;display:flex;gap:6px;overflow-x:auto;padding:2px}#strip .th{flex:none;box-sizing:border-box;width:112px;height:63px;position:relative;overflow:hidden;border-radius:4px;border:2px solid transparent;cursor:pointer}#strip .th.on{border-color:var(--acc)}#strip .th .slide{display:block;transform-origin:0 0;transform:scale(.084375);pointer-events:none;position:absolute;left:0;top:0}button{font:13px ${FONT};color:var(--ink);background:transparent;border:0;border-radius:6px;height:28px;min-width:28px;padding:0 8px;cursor:pointer}button:hover{background:var(--hover)}#cnt{font-size:13px;color:var(--mut);min-width:48px;text-align:center}`

const VIEWER_JS = `(function(){var S=[].slice.call(document.querySelectorAll('#stage .slide')),st=document.getElementById('stage'),cnt=document.getElementById('cnt'),strip=document.getElementById('strip'),i=0,T=[];
function fit(){var w=st.clientWidth,h=st.clientHeight,k=Math.min(w/${CANVAS_W},h/${CANVAS_H});S.forEach(function(s){s.style.transform='translate('+Math.round((w-${CANVAS_W}*k)/2)+'px,'+Math.round((h-${CANVAS_H}*k)/2)+'px) scale('+k+')'})}
function go(n){i=Math.max(0,Math.min(S.length-1,n));S.forEach(function(s,k){s.classList.toggle('on',k===i)});T.forEach(function(t,k){t.classList.toggle('on',k===i)});cnt.textContent=(i+1)+' / '+S.length;if(T[i]&&T[i].scrollIntoView)T[i].scrollIntoView({block:'nearest',inline:'nearest'})}
S.forEach(function(s,k){var t=document.createElement('div');t.className='th';t.appendChild(s.cloneNode(true));t.onclick=function(){go(k)};strip.appendChild(t);T.push(t)});
document.getElementById('prev').onclick=function(){go(i-1)};document.getElementById('next').onclick=function(){go(i+1)};
document.getElementById('full').onclick=function(){try{var d=document.documentElement;if(document.fullscreenElement)document.exitFullscreen();else d.requestFullscreen()}catch(e){}};
document.addEventListener('keydown',function(e){if(e.key==='ArrowRight'||e.key==='PageDown'||e.key===' ')go(i+1);else if(e.key==='ArrowLeft'||e.key==='PageUp')go(i-1);else if(e.key==='Home')go(0);else if(e.key==='End')go(S.length-1)});
st.onclick=function(e){go(e.clientX>st.clientWidth/2?i+1:i-1)};
window.addEventListener('resize',fit);if(window.ResizeObserver)new ResizeObserver(fit).observe(st);window.addEventListener('load',fit);window.addEventListener('message',function(e){if(e.data&&typeof e.data.goSlide==='number')go(e.data.goSlide)});fit();go(0)})();`

const THUMB_JS = `(function(){var s=document.querySelector('.slide');function fit(){var k=window.innerWidth/${CANVAS_W};s.style.transformOrigin='0 0';s.style.transform='scale('+k+')'}window.addEventListener('resize',fit);fit()})();`

/** The complete HTML document. Deck images must be resolved (`src`). */
export function renderDeckHtml(deck: Pick<Deck, "title" | "lang" | "theme" | "slides">, o: RenderOptions): string {
  const theme = o.preset ? { ...deck.theme, preset: o.preset } : deck.theme
  const tokens = o.tokens && !o.preset ? o.tokens : resolveTheme(theme, o.tokens ? { accent: o.tokens.accent } : {})
  const layout = layoutDeck({ slides: deck.slides, theme }, tokens)
  const ink = tokens.dark ? "#EEF0F4" : "#14161A"
  const vars = `:root{--page:${tokens.dark ? "#080A0F" : "#E9EBEF"};--ink:${ink};--mut:${tokens.dark ? "#9AA1AD" : "#5D6470"};--line:${tokens.dark ? "#22262E" : "#D5D8DE"};--acc:${tokens.dark ? tokens.accentText : tokens.accent};--hover:${tokens.dark ? "#ffffff14" : "#0000000d"}}`
  const head = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${DECK_CSP}"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(deck.title)}</title><style>${o.fontCss ?? ""}${BASE_CSS}${vars}`
  const chosen = o.mode === "single" || o.mode === "thumb" ? [Math.max(0, Math.min(layout.slides.length - 1, o.slide ?? 0))] : layout.slides.map((_, i) => i)
  const sections = chosen.map((i) => slideHtml(layout.slides[i]!, i)).join("")
  const lang = esc(deck.lang)
  if (o.mode === "single") return `<!doctype html><html lang="${lang}"><head>${head}body{width:${CANVAS_W}px;height:${CANVAS_H}px;overflow:hidden}</style></head><body>${sections}</body></html>`
  if (o.mode === "thumb") return `<!doctype html><html lang="${lang}"><head>${head}html,body{overflow:hidden;background:transparent}</style></head><body>${sections}<script>${THUMB_JS}</script></body></html>`
  if (o.mode === "print") return `<!doctype html><html lang="${lang}"><head>${head}@page{size:${CANVAS_W}px ${CANVAS_H}px;margin:0}body{-webkit-print-color-adjust:exact;print-color-adjust:exact}.slide{break-after:page;page-break-after:always}.slide:last-child{break-after:auto;page-break-after:auto}</style></head><body>${sections}</body></html>`
  const icon = (d: string) => `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`
  return `<!doctype html><html lang="${lang}"><head>${head}${VIEWER_CSS}</style></head><body><div id="stage">${sections}</div><div id="bar"><button id="prev" aria-label="Previous">${icon("m15 6-6 6 6 6")}</button><span id="cnt"></span><button id="next" aria-label="Next">${icon("m9 6 6 6-6 6")}</button><div id="strip"></div><button id="full" aria-label="Full screen">${icon("M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5")}</button></div><script>${VIEWER_JS}</script></body></html>`
}
