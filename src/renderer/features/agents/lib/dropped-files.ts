/**
 * Files dropped (or picked) into the composer from this Mac.
 *
 * The file's bytes are in the renderer, the agent may be on a server. So:
 *   - a small text file is read here (`File.text()`) and its content goes
 *     into the prompt, as before. It used to be read through `files.readFile`,
 *     which on a server target looks for the Mac path on the server and
 *     fails, so the agent received a bare /Users/… path and no content;
 *   - anything larger or binary is uploaded through the file manager's
 *     upload (`fileManager.upload`, the resumable upload the Files window
 *     uses) into the server library and mentioned by its path there;
 *   - on the local runtime the agent runs on this Mac and opens the path
 *     itself, so the path is enough;
 *   - when neither works the caller shows the reason on the chip and the
 *     path is not sent at all.
 */

/** Text file extensions whose content is read and attached. */
export const TEXT_FILE_EXTENSIONS = new Set([
  // Code
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs",
  ".py", ".rb", ".go", ".rs", ".java", ".kt", ".swift", ".c", ".cpp", ".h", ".hpp",
  ".cs", ".php", ".lua", ".r", ".m", ".mm", ".scala", ".clj", ".ex", ".exs",
  ".hs", ".elm", ".erl", ".fs", ".fsx", ".ml", ".v", ".vhdl", ".zig",
  // Config/Data
  ".json", ".yaml", ".yml", ".toml", ".xml", ".ini", ".env", ".conf", ".cfg",
  ".properties", ".plist",
  // Web
  ".html", ".htm", ".css", ".scss", ".sass", ".less", ".vue", ".svelte", ".astro",
  // Documentation
  ".md", ".mdx", ".rst", ".txt", ".text",
  // Graphics (text-based)
  ".svg",
  // Shell/Scripts
  ".sh", ".bash", ".zsh", ".fish", ".ps1", ".bat", ".cmd",
  // Other
  ".sql", ".graphql", ".gql", ".prisma", ".dockerfile", ".makefile",
  ".gitignore", ".gitattributes", ".editorconfig", ".eslintrc", ".prettierrc",
])

/** Larger text files are not inlined. */
export const MAX_FILE_SIZE_FOR_CONTENT = 100 * 1024

/** Where chat attachments land on the server: a folder of the library root (ASCII: agents pass it to shells). */
export const CHAT_ATTACHMENTS_ROOT = "library"
export const CHAT_ATTACHMENTS_FOLDER = "chat-attachments"

export const extensionOf = (name: string): string =>
  name.includes(".") ? "." + name.split(".").pop()?.toLowerCase() : ""

/** Files without an extension are likely folders or special files: never read as text. */
export const isInlineTextFile = (file: Pick<File, "name" | "size">): boolean =>
  TEXT_FILE_EXTENSIONS.has(extensionOf(file.name)) && file.size <= MAX_FILE_SIZE_FOR_CONTENT

export type DroppedFileResult =
  /** `path` goes into the mention; `content` (when present) into the prompt. */
  | { ok: true; path: string; content?: string }
  /** Nothing the agent could use: show `reason`, send no path. */
  | { ok: false; reason: "folder" | "no-path" | "upload-failed"; detail?: string }

export interface DroppedFileInput {
  file: Pick<File, "name" | "size" | "text">
  /** The file's path on this Mac (Electron `webUtils.getPathForFile`). */
  localPath?: string
  isDirectory?: boolean
}

export interface DroppedFileDeps {
  /** The agent runs on a server: a path on this Mac means nothing to it. */
  serverTarget: boolean
  /** Send the Mac file to the server; resolves with its absolute path there. */
  upload(localPath: string): Promise<string>
}

export async function prepareDroppedFile(input: DroppedFileInput, deps: DroppedFileDeps): Promise<DroppedFileResult> {
  const { file, localPath, isDirectory = false } = input
  if (!isDirectory && isInlineTextFile(file)) {
    try {
      const content = await file.text()
      // On a server only the name is mentioned: the content is in the prompt and the Mac path is dead there.
      return { ok: true, path: deps.serverTarget || !localPath ? file.name : localPath, content }
    } catch {
      // Unreadable here (gone, no permission): fall through to the path / upload.
    }
  }
  if (!deps.serverTarget) {
    return localPath ? { ok: true, path: localPath } : { ok: false, reason: "no-path" }
  }
  if (isDirectory) return { ok: false, reason: "folder" }
  if (!localPath) return { ok: false, reason: "no-path" }
  try {
    return { ok: true, path: await deps.upload(localPath) }
  } catch (error) {
    return { ok: false, reason: "upload-failed", detail: error instanceof Error ? error.message : String(error) }
  }
}

export type DroppedFileRoute = "image" | "document" | "chip"

export const IMAGE_FILE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"])

/**
 * Where a file from this Mac goes. Images are inline attachments. On a server
 * target every other file that is not a folder and is not read as inline text
 * is a document: stored as an asset and sent as a data-file part, so the
 * server copies it next to the code. Everything else keeps the mention chip
 * (small text content in the prompt, local paths, crossed-out folders).
 */
export function routeDroppedFile(file: Pick<File, "name" | "size">, opts: { serverTarget: boolean; isDirectory: boolean }): DroppedFileRoute {
  if (opts.isDirectory) return "chip"
  if (IMAGE_FILE_EXTENSIONS.has(extensionOf(file.name))) return "image"
  if (opts.serverTarget && !isInlineTextFile(file)) return "document"
  return "chip"
}
