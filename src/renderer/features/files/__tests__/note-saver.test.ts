import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { imageMarkdown, isUntitledNote, noteStem, noteTitle, resolveNoteImage } from "../files-format"
import { NoteSaver, type SaverStatus } from "../note-saver"

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe("NoteSaver", () => {
  it("debounces typing into one save based on the last revision", async () => {
    const save = vi.fn(async (text: string, base: string) => ({ revision: `${base}+${text.length}` }))
    const statuses: SaverStatus[] = []
    const saver = new NoteSaver("r0", save, (s) => statuses.push(s), 800)
    saver.change("a"); saver.change("ab"); saver.change("abc")
    expect(save).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(800)
    expect(save).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledWith("abc", "r0")
    expect(saver.baseRevision).toBe("r0+3")
    saver.change("abcd")
    await saver.flush()
    expect(save).toHaveBeenLastCalledWith("abcd", "r0+3")
    expect(statuses.at(-1)).toBe("saved")
  })

  it("stops on a conflict until the owner keeps theirs or mine", async () => {
    let disk = { text: "theirs", revision: "t1" }
    const save = vi.fn(async (text: string, base: string) => {
      // The tRPC client nests the server error in `cause` (seen with the Electron link).
      if (base !== disk.revision) throw Object.assign(new Error("Файл изменён в другом месте"), { cause: { data: { code: "CONFLICT" } } })
      disk = { text, revision: `${base}!` }
      return { revision: disk.revision }
    })
    const statuses: SaverStatus[] = []
    const saver = new NoteSaver("old", save, (s) => statuses.push(s))
    saver.change("mine")
    await saver.flush()
    expect(statuses.at(-1)).toBe("conflict")
    expect(disk.text).toBe("theirs")
    saver.change("mine 2")
    await vi.advanceTimersByTimeAsync(2000)
    expect(save).toHaveBeenCalledTimes(1)

    await saver.keepMine("mine 2", disk.revision)
    expect(disk.text).toBe("mine 2")
    expect(statuses.at(-1)).toBe("saved")

    const other = new NoteSaver("stale", save, () => {})
    other.change("x"); await other.flush()
    other.takeTheirs(disk.revision)
    expect(other.status).toBe("saved")
    expect(disk.text).toBe("mine 2")
  })
})

describe("note helpers", () => {
  it("derives titles, stems and image links", () => {
    expect(noteTitle("\n# Покупки\nмолоко")).toBe("Покупки")
    expect(noteTitle("- [ ] **Позвонить** маме")).toBe("Позвонить маме")
    expect(noteStem("# a/b: c")).toBe("a b c")
    expect(noteStem("")).toBe("Без названия")
    expect(isUntitledNote("Новая заметка (3).md")).toBe(true)
    expect(isUntitledNote("План.md")).toBe(false)
    // Whatever the language the server named the note in.
    for (const name of ["Новая заметка.md", "Без названия (2).md", "New note.md", "New note (12).md", "untitled.md", "Untitled (3).md"]) expect(isUntitledNote(name), name).toBe(true)
    for (const name of ["New note.txt", "New notes.md", "My New note.md", "Untitled draft.md"]) expect(isUntitledNote(name), name).toBe(false)
    expect(resolveNoteImage("library/Заметки/План.md", "Фото 1.png")).toBe("gora-asset://files/raw?path=library%2F%D0%97%D0%B0%D0%BC%D0%B5%D1%82%D0%BA%D0%B8%2F%D0%A4%D0%BE%D1%82%D0%BE%201.png")
    expect(resolveNoteImage("library/a/b.md", "../img/x.png")).toBe("gora-asset://files/raw?path=library%2Fimg%2Fx.png")
    expect(resolveNoteImage("library/a.md", "https://e.com/x.png")).toBe("https://e.com/x.png")
    expect(imageMarkdown("Горы (2).jpg")).toBe("![](Горы%20%282%29.jpg)")
    expect(resolveNoteImage("library/a.md", "Горы%20%282%29.jpg")).toBe(`gora-asset://files/raw?path=${encodeURIComponent("library/Горы (2).jpg")}`)
  })
})
