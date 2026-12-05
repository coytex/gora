/** The icon of a plugin archive as a data URL for an <img> (an SVG is only ever shown that way: no script runs in an image). */
import { EXT_LIMITS } from "../../../../shared/plugin-ext"

export const ICON_CANDIDATES = ["assets/icon.png", "assets/logo.png", "assets/logo.svg"] as const

function kindOf(bytes: Buffer): "png" | "jpeg" | "webp" | "svg" | null {
  if (bytes.length > 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png"
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg"
  if (bytes.length > 12 && bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP") return "webp"
  const head = bytes.subarray(0, 512).toString("utf8").trimStart().toLowerCase()
  if (head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"))) return "svg"
  return null
}

/** The file path (inside the archive root) and data URL of the first usable icon, or null. */
export function pickIcon(files: ReadonlyMap<string, Buffer>): { path: string; dataUrl: string } | null {
  for (const path of ICON_CANDIDATES) {
    const bytes = files.get(path)
    if (!bytes || bytes.length === 0 || bytes.length > EXT_LIMITS.iconBytes) continue
    const kind = kindOf(bytes)
    // The extension must agree with the bytes: a .png that is something else is not an icon.
    if (!kind || (path.endsWith(".png") && kind !== "png" && kind !== "jpeg" && kind !== "webp") || (path.endsWith(".svg") && kind !== "svg")) continue
    const mime = kind === "svg" ? "image/svg+xml" : `image/${kind}`
    return { path, dataUrl: `data:${mime};base64,${bytes.toString("base64")}` }
  }
  return null
}
