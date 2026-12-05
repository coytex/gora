import { describe, expect, it } from "vitest"
import { draftToProfile, filledFields, isDirty, profileToDraft } from "../person-profile-draft"

const profile = {
  birthday: "1990-05-01",
  phones: [{ label: "мобильный", value: "+7 900 000-00-00" }],
  work: { title: "Дизайнер", company: "Студия" },
  addresses: [{ kind: "home" as const, city: "Казань" }],
}

describe("person profile draft", () => {
  it("lists only the fields that hold something", () => {
    const draft = profileToDraft(profile, "")
    expect(filledFields(draft)).toEqual(["birthday", "phones", "jobTitle", "company"])
    expect(filledFields(profileToDraft({}, ""))).toEqual([])
  })

  it("counts notes and the «не предлагать на главной» switch as facts", () => {
    expect(filledFields(profileToDraft({ hideFromHome: true }, "позвонить после праздников"))).toEqual(["notes", "hideFromHome"])
  })

  it("round-trips a saved profile without changing it", () => {
    const draft = profileToDraft(profile, "заметка")
    const back = draftToProfile(draft)
    expect(back.notes).toBe("заметка")
    expect(back.profile.birthday).toBe("1990-05-01")
    expect(back.profile.phones).toEqual([{ label: "мобильный", value: "+7 900 000-00-00" }])
    expect(back.profile.work).toEqual({ title: "Дизайнер", company: "Студия", note: undefined })
    expect(back.profile.addresses).toEqual([{ kind: "home", label: undefined, line: undefined, city: "Казань", country: undefined, note: undefined }])
  })

  it("is dirty only after a real change, so «Сохранить» stays out of the way", () => {
    const saved = profileToDraft(profile, "")
    expect(isDirty(profileToDraft(profile, ""), saved)).toBe(false)
    const edited = profileToDraft(profile, "")
    edited.text.education = "МГУ"
    expect(isDirty(edited, saved)).toBe(true)
    const emptied = profileToDraft(profile, "")
    emptied.text.birthday = ""
    expect(isDirty(emptied, saved)).toBe(true)
    // Whitespace alone is not a change worth saving.
    const spaced = profileToDraft(profile, "")
    spaced.text.education = "   "
    expect(isDirty(spaced, saved)).toBe(false)
  })
})
