import { appendFile, link, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createSharedFileIndex } from "../../finder/shared-files"
import { createFileManager, noteFileStem, sha256Hex, type FileManager } from "../core"
import { createIndexNoteCommit } from "../index-commit"
import { withLocale } from "../../../main/lib/i18n"

let base: string
let files: string
beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "gora-notes-"))
  files = join(base, "files")
  await mkdir(join(files, "library", "Заметки"), { recursive: true })
})
afterEach(async () => { await rm(base, { recursive: true, force: true }) })

const manager = (extra: Partial<Parameters<typeof createFileManager>[0]> = {}): FileManager =>
  createFileManager({ filesRoot: files, roots: [{ id: "library", label: "Библиотека" }], ...extra })

// Markdown with everything a careless serializer would rewrite.
const ORIGINAL = [
  "# План  ", "", "* звёздочка-маркер", "+ плюс-маркер", "1) скобка", "", "- [ ] задача", "- [X] сделано",
  "", "__жирный__ и _курсив_ и ~~зачёркнуто~~", "", "| a | b |", "|:--|--:|", "| 1 | 2 |", "",
  "```ts", "const x  =  1", "```", "", "<!-- комментарий -->", "Строка с двумя пробелами  ", "следующая", "",
  "![фото](<Фото 1.png>)", "[ссылка](https://example.com \"title\")", "",
].join("\r\n")

describe("notes", () => {
  it("round-trips untouched content byte for byte and saves only the edit", async () => {
    await writeFile(join(files, "library", "Заметки", "План.md"), ORIGINAL)
    const fm = manager()
    const note = await fm.readNote("library/Заметки/План.md")
    expect(note.text).toBe(ORIGINAL)
    expect(note.revision).toBe(sha256Hex(Buffer.from(ORIGINAL)))

    const edited = note.text.replace("- [ ] задача", "- [x] задача")
    const saved = await fm.writeNote({ path: note.path, text: edited, baseRevision: note.revision })
    const onDisk = await readFile(join(files, "library", "Заметки", "План.md"), "utf8")
    expect(onDisk).toBe(edited)
    // Everything except the one checkbox is unchanged (CRLF, markers, tables, code, comments, trailing spaces).
    expect(onDisk.replace("- [x] задача", "- [ ] задача")).toBe(ORIGINAL)
    expect(saved.revision).toBe(sha256Hex(Buffer.from(edited)))
    expect((await fm.list({ path: "library/Заметки" })).entries.map((e) => e.name)).toEqual(["План.md"])
  })

  it("refuses a save when the file changed elsewhere and keeps both sides intact", async () => {
    const path = join(files, "library", "Заметки", "a.md")
    await writeFile(path, "мой текст")
    const fm = manager()
    const mine = await fm.readNote("library/Заметки/a.md")
    await writeFile(path, "чужая правка")
    await expect(fm.writeNote({ path: mine.path, text: "моя правка", baseRevision: mine.revision }))
      .rejects.toMatchObject({ code: "CONFLICT", message: "Файл изменён в другом месте" })
    expect(await readFile(path, "utf8")).toBe("чужая правка")
    // «Оставить мою»: save again on top of their revision.
    const theirs = await fm.readNote("library/Заметки/a.md")
    await fm.writeNote({ path: mine.path, text: "моя правка", baseRevision: theirs.revision })
    expect(await readFile(path, "utf8")).toBe("моя правка")
  })

  it("commits indexed files through the shared-file index and drops the helper's untouched retained copy", async () => {
    const dir = join(files, "library", "Заметки")
    const path = join(dir, "b.md")
    await writeFile(path, "v1")
    // Same contract as posix-commit.py: hard-link the old inode as Gora-conflict-*, then replace.
    const commitReplacement = async ({ root, relativePath, stageName }: { root: string; relativePath: string; stageName: string }) => {
      const target = join(root, relativePath), parent = join(target, "..")
      const retainedName = `Gora-conflict-${Math.random().toString(16).slice(2)}--${relativePath.split("/").pop()}`
      await link(target, join(parent, retainedName))
      await rename(join(parent, stageName), target)
      return { retainedName }
    }
    const index = createSharedFileIndex({ roots: [{ id: "library", path: join(files, "library"), writable: true }], commitReplacement })
    await index.reconcile()
    const noteCommit = createIndexNoteCommit({ index, rootPath: () => join(files, "library"), graceMs: 50 })
    const fm = manager({ commitExisting: noteCommit.commitExisting, hiddenPaths: noteCommit.hiddenPaths })
    const note = await fm.readNote("library/Заметки/b.md")
    await fm.writeNote({ path: note.path, text: "v2", baseRevision: note.revision })
    expect(await readFile(path, "utf8")).toBe("v2")
    expect((await readdir(dir)).filter((n) => n.startsWith("Gora-conflict-"))).toHaveLength(1)
    // …but the file manager does not list the copy while it waits for cleanup.
    expect((await fm.list({ path: "library/Заметки" })).entries.map((e) => e.name)).toEqual(["b.md"])
    await new Promise((done) => setTimeout(done, 120))
    expect((await readdir(dir)).filter((n) => n.startsWith("Gora-conflict-"))).toEqual([])

    // A late write into the retained old inode (an open SMB handle) is kept.
    const again = await fm.readNote("library/Заметки/b.md")
    await fm.writeNote({ path: again.path, text: "v3", baseRevision: again.revision })
    const [copy] = (await readdir(dir)).filter((n) => n.startsWith("Gora-conflict-"))
    await appendFile(join(dir, copy!), " + late SMB edit")
    await new Promise((done) => setTimeout(done, 120))
    expect(await readFile(join(dir, copy!), "utf8")).toBe("v2 + late SMB edit")
    // A kept copy (someone wrote into it) is listed for the owner.
    expect((await fm.list({ path: "library/Заметки" })).entries.map((e) => e.name)).toContain(copy)

    // A stale base is a conflict through the index path too.
    await expect(fm.writeNote({ path: again.path, text: "x", baseRevision: again.revision })).rejects.toMatchObject({ code: "CONFLICT" })
  })

  it("creates notes named after their first line and stores pasted images next to them", async () => {
    const fm = manager()
    const first = await fm.createNote({ dir: "library/Заметки" })
    const second = await fm.createNote({ dir: "library/Заметки" })
    expect([first.name, second.name]).toEqual(["Новая заметка.md", "Новая заметка (2).md"])
    expect(noteFileStem("# Покупки на неделю")).toBe("Покупки на неделю")
    expect(noteFileStem("- [ ] **Позвонить**: маме / папе")).toBe("Позвонить маме папе")
    expect(noteFileStem("   ")).toBe("Без названия")
    expect(noteFileStem("vault")).toBe("vault")
    // In English the default names are English, numbered the same way.
    const en = await withLocale("en", async () => [await fm.createNote({ dir: "library/Заметки" }), await fm.createNote({ dir: "library/Заметки" })])
    expect(en.map((entry) => entry.name)).toEqual(["New note.md", "New note (2).md"])
    expect(withLocale("en", () => noteFileStem("   "))).toBe("Untitled")
    const image = await fm.writeNewFile({ dir: "library/Заметки", name: "Вставка.png", data: Buffer.from([137, 80, 78, 71]) })
    const again = await fm.writeNewFile({ dir: "library/Заметки", name: "Вставка.png", data: Buffer.from([1]) })
    expect([image.path, again.path]).toEqual(["library/Заметки/Вставка.png", "library/Заметки/Вставка (2).png"])
  })
})
