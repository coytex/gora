import { afterEach, describe, expect, it } from "vitest"
import { configureLocaleStore, setOwnerLocale } from "../i18n"
import { localizeSeeded } from "../seeded-names"

afterEach(() => { configureLocaleStore(null); setOwnerLocale("ru") })

describe("localizeSeeded", () => {
  it("shows the seeded default names in the owner's language", () => {
    setOwnerLocale("en")
    expect(localizeSeeded({ id: "hub-default", name: "Основной" }).name).toBe("Main")
    expect(localizeSeeded({ id: "diary-default", name: "Дневник" }).name).toBe("Diary")
    const notes = localizeSeeded({ id: "notes-default", name: "Заметки", description: "Заметки из прежнего хранилища заметок" })
    expect(notes).toMatchObject({ name: "Notes", description: "Notes from the former notes vault" })
  })
  it("keeps the owner's own name and other rows", () => {
    setOwnerLocale("en")
    expect(localizeSeeded({ id: "hub-default", name: "Гора" }).name).toBe("Гора")
    expect(localizeSeeded({ id: "other", name: "Основной" }).name).toBe("Основной")
  })
  it("leaves Russian as stored", () => {
    setOwnerLocale("ru")
    expect(localizeSeeded({ id: "hub-default", name: "Main" }).name).toBe("Основной")
    expect(localizeSeeded({ id: "hub-default", name: "Основной" }).name).toBe("Основной")
  })
})
