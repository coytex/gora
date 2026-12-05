/**
 * Files of the page as «paths».
 *
 * The renderer's file code was written for a Mac: a dropped or picked file is a PATH (`webUtils.getPathForFile`,
 * `goraFiles.pick`), which it hands back to `goraFiles.inspect/enqueue` or `fileManager.upload`. A browser has no paths,
 * only `File` objects. This registry gives each File (or dropped folder) a stable fake path, `/web-upload/<id>/<name>`,
 * and turns it back into the File when the upload runs. The path never leaves the page: the server sees names, sizes and
 * the folder structure only, exactly as with a Mac path.
 *
 * Folders: `<input webkitdirectory>` gives a flat FileList with `webkitRelativePath`; a drop gives a directory entry
 * (`webkitGetAsEntry`), which is walked asynchronously when the queue asks (`load`). Finder metadata and empty names
 * are left out like the Mac queue does.
 */

export interface FolderFile {
  file: File
  name: string
  /** Folder of the file inside the dropped folder, starting with the folder's own name: `Photos/2026`. */
  relativeDir: string
}

export type FileTree = { files: FolderFile[]; emptyDirs: string[] }

export type RegistryEntry =
  | { kind: "file"; name: string; file: File }
  | { kind: "dir"; name: string; load: () => Promise<FileTree> }

export const UPLOAD_PATH_PREFIX = "/web-upload/"

const JUNK = new Set([".DS_Store", "Thumbs.db", "desktop.ini", ".Spotlight-V100", ".Trashes", ".fseventsd", "__MACOSX"])
export const isJunkName = (name: string): boolean => JUNK.has(name) || name.startsWith("._")

/** A hard limit like the Mac queue's: more files in one folder is refused with a message. */
export const MAX_FOLDER_FILES = 50_000

export class FileRegistry {
  private readonly entries = new Map<string, RegistryEntry>()
  private readonly byFile = new WeakMap<File, string>()
  private counter = 0

  private path(name: string): string {
    this.counter += 1
    return `${UPLOAD_PATH_PREFIX}${Date.now().toString(36)}${this.counter.toString(36)}/${name.replace(/[/\\]/g, "_")}`
  }

  addFile(file: File): string {
    const known = this.byFile.get(file)
    if (known && this.entries.has(known)) return known
    const path = this.path(file.name || "file")
    this.entries.set(path, { kind: "file", name: file.name || "file", file })
    this.byFile.set(file, path)
    return path
  }

  addFolder(name: string, load: () => Promise<FileTree>): string {
    const path = this.path(name || "folder")
    let cached: Promise<FileTree> | null = null
    this.entries.set(path, { kind: "dir", name: name || "folder", load: () => (cached ??= load()) })
    return path
  }

  /** A picked folder (`webkitdirectory`): every file carries its `webkitRelativePath`. */
  addPickedFolder(files: File[]): string | null {
    const first = files.find((file) => file.webkitRelativePath)
    if (!first) return null
    const top = first.webkitRelativePath.split("/")[0]!
    return this.addFolder(top, async () => treeFromRelativePaths(files, top))
  }

  get(path: string): RegistryEntry | undefined {
    return this.entries.get(path)
  }

  /** Forget what a finished upload held (the File stays alive only while something else holds it). */
  release(path: string): void {
    this.entries.delete(path)
  }
}

export function treeFromRelativePaths(files: File[], top: string): FileTree {
  const tree: FileTree = { files: [], emptyDirs: [] }
  for (const file of files) {
    const parts = (file.webkitRelativePath || `${top}/${file.name}`).split("/")
    if (parts.some(isJunkName)) continue
    if (tree.files.length >= MAX_FOLDER_FILES) throw new Error(`more than ${MAX_FOLDER_FILES} files in «${top}»`)
    tree.files.push({ file, name: parts[parts.length - 1]!, relativeDir: parts.slice(0, -1).join("/") })
  }
  tree.files.sort((a, b) => (a.relativeDir + "/" + a.name).localeCompare(b.relativeDir + "/" + b.name))
  if (!tree.files.length) tree.emptyDirs.push(top)
  return tree
}

// ── Dropped directory entries (webkitGetAsEntry) ──────────────────────────────────────────────────────────────

const readAll = (reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> =>
  new Promise((resolve, reject) => {
    const out: FileSystemEntry[] = []
    const next = () =>
      reader.readEntries((batch) => {
        if (!batch.length) return resolve(out)
        out.push(...batch)
        next()
      }, reject)
    next()
  })

const fileOf = (entry: FileSystemFileEntry): Promise<File> => new Promise((resolve, reject) => entry.file(resolve, reject))

export async function treeFromDirectoryEntry(root: FileSystemDirectoryEntry): Promise<FileTree> {
  const tree: FileTree = { files: [], emptyDirs: [] }
  const walk = async (dir: FileSystemDirectoryEntry, rel: string): Promise<boolean> => {
    let any = false
    const children = (await readAll(dir.createReader())).sort((a, b) => a.name.localeCompare(b.name))
    for (const child of children) {
      if (isJunkName(child.name)) continue
      if (child.isDirectory) {
        if (await walk(child as FileSystemDirectoryEntry, `${rel}/${child.name}`)) any = true
        else tree.emptyDirs.push(`${rel}/${child.name}`)
        continue
      }
      if (tree.files.length >= MAX_FOLDER_FILES) throw new Error(`more than ${MAX_FOLDER_FILES} files in «${root.name}»`)
      tree.files.push({ file: await fileOf(child as FileSystemFileEntry), name: child.name, relativeDir: rel })
      any = true
    }
    return any
  }
  if (!(await walk(root, root.name))) tree.emptyDirs.push(root.name)
  tree.emptyDirs = tree.emptyDirs.filter((dir) => !tree.emptyDirs.some((other) => other !== dir && other.startsWith(`${dir}/`)))
  return tree
}

/**
 * Remember which of a drop's Files are folders. Must run synchronously inside the drop event (the items are gone after
 * the first await), so it is a capture-phase listener on the document; the renderer's own handler runs after it and asks
 * `getPathForFile`.
 */
export function watchDrops(win: Window & typeof globalThis, directories: WeakMap<File, FileSystemDirectoryEntry>): () => void {
  const onDrop = (event: DragEvent) => {
    const transfer = event.dataTransfer
    if (!transfer) return
    const files = Array.from(transfer.files)
    let index = 0
    for (const item of Array.from(transfer.items ?? [])) {
      if (item.kind !== "file") continue
      const file = files[index]
      index += 1
      const entry = item.webkitGetAsEntry?.()
      if (file && entry?.isDirectory) directories.set(file, entry as FileSystemDirectoryEntry)
    }
  }
  win.document.addEventListener("drop", onDrop, true)
  return () => win.document.removeEventListener("drop", onDrop, true)
}
