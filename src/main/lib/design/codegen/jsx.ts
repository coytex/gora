/** Small JSX/TypeScript writing helpers (pure). */
import { translit } from "../../../../shared/design-canvas/translit"

/** `Список заказов` to `SpisokZakazov`, always a valid identifier. */
export function pascal(name: string, fallback = "Item"): string {
  const words = translit(name).split(/[^A-Za-z0-9]+/).filter(Boolean)
  const s = words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join("")
  return /^[A-Za-z]/.test(s) ? s : s ? `${fallback}${s}` : fallback
}
export function camel(name: string, fallback = "value"): string {
  const p = pascal(name, fallback)
  const s = p.charAt(0).toLowerCase() + p.slice(1)
  return RESERVED.has(s) ? `${s}Value` : s
}
const RESERVED = new Set(["class", "default", "new", "delete", "switch", "case", "function", "return", "var", "let", "const", "if", "else", "for", "while", "do", "in", "of", "this", "null", "true", "false", "void", "typeof", "export", "import", "key", "ref", "children", "className", "gid", "onClick"])
export const kebab = (name: string): string => translit(name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "x"

export const str = (s: string): string => JSON.stringify(s)
/** The text of a JSX child: plain when it is safe, a string expression otherwise. */
export function jsxText(s: string): string {
  return /^[^\s{}<>&\\][^{}<>&\\\n]*[^\s{}<>&\\]$|^[^\s{}<>&\\]$/.test(s) ? s : `{${str(s)}}`
}
/** `className="..."`, or an expression when the string has a backslash or a double quote (JSX attribute strings do not unescape). */
export function classAttr(c: string): string {
  return /[\\"]/.test(c) ? `className={${str(c)}}` : `className="${c}"`
}
const SVG_ATTR: Record<string, string> = { viewbox: "viewBox", preserveaspectratio: "preserveAspectRatio", gradientunits: "gradientUnits", gradienttransform: "gradientTransform" }
/** `name="value"`, or `name={"value"}` when the value holds a quote, backslash, ampersand, brace-sensitive or line-break character (JSX attribute strings have no escapes). */
export function jsxAttr(name: string, value: string): string {
  return /[\\"&\n\r<>{}]/.test(value) ? `${name}={${str(value)}}` : `${name}="${value}"`
}
export function jsxAttrName(k: string): string {
  if (SVG_ATTR[k.toLowerCase()]) return SVG_ATTR[k.toLowerCase()]!
  return k.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase())
}
export const indent = (n: number): string => "  ".repeat(n)
