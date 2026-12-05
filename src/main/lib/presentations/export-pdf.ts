/** PNG of a slide and PDF of a deck through the Chromium the `screenshot` tool uses (no network, fonts embedded). */
import type { Deck } from "../../../shared/presentations/schema"
import { renderDeckHtml } from "../../../shared/presentations/render-html"
import { findBrowser, captureDetailed, printToPdf, type BrowserInstall } from "../chat-files/screenshot-tool"
import { presentationFontCss } from "./fonts"

export function presentationBrowser(): BrowserInstall | null {
  return findBrowser()
}

export async function renderSlidePng(deck: Deck, index: number, browser: BrowserInstall): Promise<Buffer> {
  const html = renderDeckHtml(deck, { mode: "single", slide: index, fontCss: presentationFontCss() })
  const { png } = await captureDetailed({
    target: { kind: "html", html }, width: 1280, height: 720, fullPage: false,
    allowFile: () => false, isAllowedUrlHost: async () => false, timeoutMs: 40_000,
  }, browser)
  return png
}

export async function renderPdf(deck: Deck, browser: BrowserInstall): Promise<Buffer> {
  return printToPdf({ html: renderDeckHtml(deck, { mode: "print", fontCss: presentationFontCss() }), timeoutMs: 90_000 }, browser)
}
