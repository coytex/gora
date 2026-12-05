const extensionOf = (name: string) => (name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "")

/** File extensions whose grammar has another name in the highlighter. */
const FENCE_ALIASES: Record<string, string> = {
  yml: "yaml", htm: "html", sh: "bash", zsh: "bash", py: "python", rs: "rust", md: "markdown", kt: "kotlin", h: "c", hpp: "cpp", cc: "cpp",
  svg: "xml", plist: "xml", vtt: "plaintext", srt: "plaintext", log: "plaintext", txt: "plaintext", csv: "plaintext", tsv: "plaintext",
}

/** The language a fenced block gets for syntax colours. */
export function fenceLanguage(name: string): string {
  const ext = extensionOf(name)
  return FENCE_ALIASES[ext] ?? (/^[a-z0-9]{1,8}$/.test(ext) ? ext : "")
}

/** A page shown from its text (the server sends HTML as an attachment, which a frame would not draw): no scripts, no network. */
const PAGE_CSP = "default-src 'none'; img-src data: blob:; media-src data: blob:; style-src 'unsafe-inline'; font-src data:"
export function pageDocument(html: string): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${PAGE_CSP}">`
  const head = /<head(\s[^>]*)?>/i.exec(html)
  if (head) return html.slice(0, head.index + head[0].length) + meta + html.slice(head.index + head[0].length)
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html)
  if (doctype) return doctype[0] + meta + html.slice(doctype[0].length)
  return meta + html
}
