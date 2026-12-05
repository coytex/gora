/**
 * Image grouping for chat markdown.
 *
 * Decision: only an image-ONLY paragraph becomes a gallery (images separated by
 * whitespace, spaces, soft breaks). An image inside a paragraph that also has
 * text stays inline, as before. Images in a fenced code block are never touched.
 * Images separated by blank lines are separate paragraphs (and separate Streamdown
 * blocks), so `joinImageLines` first glues image-only lines into one paragraph.
 */
import { Children, isValidElement, type ReactNode } from "react"

export interface GalleryImage {
  src: string
  alt?: string
}

const IMAGE = String.raw`!\[[^\]\n]*\]\([^)\s\n]+(?:\s+"[^"\n]*")?\)`
const IMAGE_ONLY_LINE = new RegExp(String.raw`^ {0,3}${IMAGE}(?:[ \t]*${IMAGE})*[ \t]*$`)
const FENCE = /^ {0,3}(`{3,}|~{3,})/

/**
 * Removes the blank lines between image-only lines (outside code fences), so
 * `![a](x)\n\n![b](y)` is one paragraph and renders as one gallery.
 */
export function joinImageLines(markdown: string): string {
  if (!markdown.includes("![")) return markdown
  const lines = markdown.split("\n")
  const out: string[] = []
  let fence: string | null = null
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    const m = FENCE.exec(line)
    if (m) {
      const marker = m[1]!
      if (fence === null) fence = marker
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null
      out.push(line)
      i++
      continue
    }
    if (fence === null && line.trim() === "") {
      let j = i
      while (j < lines.length && lines[j]!.trim() === "") j++
      const prev = out[out.length - 1]
      const next = lines[j]
      if (prev !== undefined && next !== undefined && IMAGE_ONLY_LINE.test(prev) && IMAGE_ONLY_LINE.test(next)) {
        i = j
        continue
      }
    }
    out.push(line)
    i++
  }
  return out.join("\n")
}

/**
 * The images of a paragraph's rendered children when the paragraph holds only
 * images (whitespace and line breaks between them are ignored); otherwise null.
 */
export function imageOnlyChildren(children: ReactNode, isImage: (type: unknown) => boolean): GalleryImage[] | null {
  const items: GalleryImage[] = []
  for (const child of Children.toArray(children)) {
    if (typeof child === "string") {
      if (child.trim() === "") continue
      return null
    }
    if (!isValidElement(child)) return null
    if (child.type === "br") continue
    if (!isImage(child.type)) return null
    const props = child.props as { src?: unknown; alt?: unknown }
    if (typeof props.src !== "string" || !props.src) return null
    items.push({ src: props.src, alt: typeof props.alt === "string" ? props.alt : undefined })
  }
  return items.length > 0 ? items : null
}
