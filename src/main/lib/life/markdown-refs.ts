/**
 * Markdown image-reference helpers shared by the diary's Markdown import /
 * export (`./diary-portable.ts`, runs where the database is) and by the
 * desktop half of the split procedures (`server-connection/split`, runs on
 * the Mac next to the picked files). Pure: Markdown parsing plus path
 * confinement, no database, no runtime, no `electron`.
 */
import { parser } from "@lezer/markdown"
import { realpathSync } from "node:fs"
import { isAbsolute, relative, resolve, sep } from "node:path"

/** `![alt](reference)` — the reference is group 2 (no spaces, no closing paren). */
export const MARKDOWN_IMAGE_REF = /!\[([^\]]*)\]\(([^\s)]+)\)/g

export type CodeRange = { from: number; to: number }

export function literalCodeRanges(markdown: string): CodeRange[] {
  const ranges: CodeRange[] = []
  parser.parse(markdown).iterate({
    enter(node) {
      if (["FencedCode", "CodeBlock", "InlineCode"].includes(node.name)) {
        ranges.push({ from: node.from, to: node.to })
        return false
      }
      return undefined
    },
  })
  return ranges
}

export function insideCode(ranges: CodeRange[], offset: number, length: number): boolean {
  return ranges.some((range) => range.from <= offset && range.to >= offset + length)
}

/** Resolve a portable asset only inside the explicitly chosen Markdown root. */
export function confinedAsset(root: string, reference: string): string {
  const realRoot = realpathSync(root)
  const candidate = resolve(realRoot, reference)
  const lexical = relative(realRoot, candidate)
  if (lexical === ".." || lexical.startsWith(".." + sep) || isAbsolute(lexical)) throw new Error("Asset escapes selected root")
  const target = realpathSync(candidate)
  const rel = relative(realRoot, target)
  if (rel === ".." || rel.startsWith(".." + sep) || rel === "" || isAbsolute(rel)) throw new Error("Asset escapes selected root")
  return target
}

/** A reference the importer leaves alone: a URL scheme or an absolute path. */
export function isExternalReference(ref: string): boolean {
  return /^[a-z][a-z\d+.-]*:/i.test(ref) || ref.startsWith("/")
}

/**
 * Relative image references of a Markdown document (outside code) that
 * resolve to files inside `baseDir`: `ref → absolute source path`. Absolute
 * and `file:` references and missing files become warnings; a reference that
 * escapes `baseDir` throws, exactly like the on-disk importer always did.
 */
export function collectMarkdownAssetRefs(content: string, baseDir: string): { assets: Map<string, string>; warnings: string[] } {
  const assets = new Map<string, string>()
  const warnings: string[] = []
  const code = literalCodeRanges(content)
  content.replace(MARKDOWN_IMAGE_REF, (full, _alt: string, ref: string, offset: number) => {
    if (insideCode(code, offset, full.length)) return full
    if (isExternalReference(ref)) {
      if (ref.startsWith("/") || /^file:/i.test(ref)) warnings.push(`Unsupported absolute asset: ${ref}`)
      return full
    }
    try {
      assets.set(ref, confinedAsset(baseDir, decodeURIComponent(ref)))
      return full
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") {
        warnings.push(`Missing asset: ${ref}`)
        return full
      }
      throw e
    }
  })
  return { assets, warnings }
}

/** Rewrite image references outside code; `replace` returns the new target or null to keep the reference. */
export function rewriteMarkdownAssetRefs(content: string, replace: (ref: string) => string | null): string {
  const code = literalCodeRanges(content)
  return content.replace(MARKDOWN_IMAGE_REF, (full, alt: string, ref: string, offset: number) => {
    if (insideCode(code, offset, full.length)) return full
    const target = replace(ref)
    return target === null ? full : `![${alt}](${target})`
  })
}
