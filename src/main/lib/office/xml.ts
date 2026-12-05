/** XML helpers: parse without entities or DTDs, bounded depth; small tree utilities over the ordered form. */
import { XMLParser } from "fast-xml-parser"
import { OFFICE_LIMITS, OfficeError } from "./limits"

export type XNode = Record<string, unknown>

/** Office XML has no use for DTDs: refuse them (XXE, billion laughs) and absurd nesting. */
export function assertSafeXml(xml: string, label = "XML"): void {
  if (xml.length > OFFICE_LIMITS.xmlBytes) throw new OfficeError(`${label} is too large`, "too_large")
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new OfficeError(`${label} contains a DTD or entity declaration, refused`, "unsafe_xml")
  let depth = 0
  const tag = /<(\/?)([^\s>\/!?][^\s>]*)[^>]*?(\/?)>/g
  for (let m = tag.exec(xml); m; m = tag.exec(xml)) {
    if (m[3]) continue
    depth += m[1] ? -1 : 1
    if (depth > OFFICE_LIMITS.xmlDepth) throw new OfficeError(`${label} is nested deeper than ${OFFICE_LIMITS.xmlDepth} levels`, "unsafe_xml")
  }
}

const parser = new XMLParser({
  preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: "@", trimValues: false,
  processEntities: true, htmlEntities: false, parseTagValue: false, parseAttributeValue: false,
})
const flat = new XMLParser({
  ignoreAttributes: false, attributeNamePrefix: "@", trimValues: true, processEntities: true, parseTagValue: false, parseAttributeValue: false,
})

/** Document-ordered tree: `[{ tag: [children…], ":@": {"@attr": …} }, { "#text": "…" }]`. */
export function parseOrdered(xml: string, label?: string): XNode[] {
  assertSafeXml(xml, label)
  return parser.parse(xml) as XNode[]
}
export function parseFlat(xml: string, label?: string): Record<string, any> {
  assertSafeXml(xml, label)
  return flat.parse(xml) as Record<string, any>
}

export const tagOf = (node: XNode): string => Object.keys(node).find((key) => key !== ":@") ?? ""
export const kids = (node: XNode): XNode[] => { const t = tagOf(node); const v = node[t]; return Array.isArray(v) ? (v as XNode[]) : [] }
export const attr = (node: XNode, name: string): string | undefined => ((node[":@"] as Record<string, string> | undefined) ?? {})[`@${name}`]
export const textValue = (node: XNode): string => (typeof node["#text"] === "string" ? (node["#text"] as string) : "")

/** Depth-first search for elements with this tag (not descending into matches unless `deep`). */
export function findAll(nodes: XNode[], tag: string, deep = false): XNode[] {
  const out: XNode[] = []
  const walk = (list: XNode[]) => {
    for (const node of list) {
      const name = tagOf(node)
      if (name === tag) { out.push(node); if (!deep) continue }
      walk(kids(node))
    }
  }
  walk(nodes)
  return out
}
export const child = (node: XNode, tag: string): XNode | undefined => kids(node).find((k) => tagOf(k) === tag)

export function escapeXml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
}
export function unescapeXml(text: string): string {
  return text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d))).replace(/&amp;/g, "&")
}
/** Text of an element's subtree (text nodes only). */
export function plainText(nodes: XNode[]): string {
  let out = ""
  for (const node of nodes) { out += textValue(node); out += plainText(kids(node)) }
  return out
}
