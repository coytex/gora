import { describe, expect, it } from "vitest"
import { findByPersonName, personNameKey } from "./person-name"

describe("personNameKey", () => {
  it("gives every case and spelling of one name the same key", () => {
    const key = personNameKey("Лианна")
    for (const form of ["Лиана", "Лианой", "Лиану", "Лианы", "лиане", " ЛИАННА "]) expect(personNameKey(form)).toBe(key)
    expect(personNameKey("Маиса")).toBe(personNameKey("Маис"))
    expect(personNameKey("Тимуром")).toBe(personNameKey("Тимур"))
    expect(personNameKey("Милэна")).toBe(personNameKey("Милена"))
    expect(personNameKey("Алёна")).toBe(personNameKey("Алена"))
  })

  it("keeps short and different names apart", () => {
    expect(personNameKey("Ян")).not.toBe(personNameKey("Яна"))
    expect(personNameKey("Лиза")).not.toBe(personNameKey("Лиана"))
    expect(personNameKey("Victoria")).toBe("victoria")
    expect(personNameKey("Друг (азерболс)")).toBe("друг азерболс")
  })
})

describe("findByPersonName", () => {
  const people = [
    { id: "liana", name: "Лианна", aliases: ["Лианка"] },
    { id: "mais", name: "Маис", aliases: [] },
    { id: "vika", name: "Вика", aliases: ["Victoria"] },
  ]
  const names = (p: (typeof people)[number]) => [p.name, ...p.aliases]

  it("finds a person by any case form of the name or an alias", () => {
    expect(findByPersonName(people, "Лианой", names)?.id).toBe("liana")
    expect(findByPersonName(people, "Лианку", names)?.id).toBe("liana")
    expect(findByPersonName(people, "Маиса", names)?.id).toBe("mais")
    expect(findByPersonName(people, "victoria", names)?.id).toBe("vika")
    expect(findByPersonName(people, "Тимур", names)).toBeNull()
    expect(findByPersonName(people, "  ", names)).toBeNull()
  })

  it("prefers an exact name over a key collision", () => {
    const both = [{ id: "a", name: "Лиана", aliases: [] }, { id: "b", name: "Лианна", aliases: [] }]
    expect(findByPersonName(both, "Лианна", (p) => [p.name, ...p.aliases])?.id).toBe("b")
  })
})
