import type { AddressKind, ContactChannel, PersonAddress, PersonProfile, SocialChannel, WorkInfo } from "../../../../shared/person-profile"

/** The dossier fields in the order the owner reads them; one id per row of the form. */
export const PROFILE_FIELDS = [
  "birthday", "ageNote", "geography", "aliases", "phones", "emails", "socials",
  "jobTitle", "company", "workNote", "education", "living", "bio", "notes", "hideFromHome",
] as const
export type ProfileFieldId = (typeof PROFILE_FIELDS)[number]

/** The editable text of a field, one string each (phones, emails and socials are one line per entry). */
export type TextFieldId = Exclude<ProfileFieldId, "hideFromHome">

export type AddressDraft = PersonAddress & { _key: string }

export interface ProfileDraft {
  text: Record<TextFieldId, string>
  hideFromHome: boolean
  addresses: AddressDraft[]
}

export function channelsToLines(channels: ContactChannel[] | undefined): string {
  return (channels ?? []).map((c) => (c.label ? `${c.label}: ${c.value}` : c.value)).join("\n")
}

export function linesToChannels(text: string): ContactChannel[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const idx = line.indexOf(":")
      if (idx > 0 && idx < 24) return { label: line.slice(0, idx).trim(), value: line.slice(idx + 1).trim() }
      return { value: line }
    })
    .filter((c) => c.value)
}

export function socialsToLines(socials: SocialChannel[] | undefined): string {
  return (socials ?? []).map((s) => `${s.network}: ${s.handle}${s.url ? ` ${s.url}` : ""}`).join("\n")
}

export function linesToSocials(text: string): SocialChannel[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const m = line.match(/^([a-zA-Z0-9_]+)\s*[:：]\s*(.+)$/)
      if (m) {
        const rest = m[2].trim().split(/\s+/)
        return { network: m[1].toLowerCase(), handle: rest[0] ?? "", url: rest[1] }
      }
      return { network: "other", handle: line }
    })
    .filter((s) => s.handle)
}

let keySeed = 0
export function emptyAddress(): AddressDraft {
  keySeed += 1
  return { _key: `a${keySeed}`, kind: "other", label: "", line: "", city: "", country: "", note: "" }
}

export function profileToDraft(profile: PersonProfile, notes: string): ProfileDraft {
  return {
    text: {
      birthday: profile.birthday ?? "",
      ageNote: profile.ageNote ?? "",
      geography: profile.geography ?? "",
      aliases: (profile.aliases ?? []).join(", "),
      phones: channelsToLines(profile.phones),
      emails: channelsToLines(profile.emails),
      socials: socialsToLines(profile.socials),
      jobTitle: profile.work?.title ?? "",
      company: profile.work?.company ?? "",
      workNote: profile.work?.note ?? "",
      education: profile.education ?? "",
      living: profile.livingSituation ?? "",
      bio: profile.bio ?? "",
      notes,
    },
    hideFromHome: profile.hideFromHome ?? false,
    addresses: (profile.addresses ?? []).map((a) => ({ ...a, _key: emptyAddress()._key })),
  }
}

export function draftToProfile(draft: ProfileDraft): { profile: PersonProfile; notes: string } {
  const x = draft.text
  const work: WorkInfo | undefined =
    x.jobTitle || x.company || x.workNote
      ? { title: x.jobTitle.trim() || undefined, company: x.company.trim() || undefined, note: x.workNote.trim() || undefined }
      : undefined
  return {
    notes: x.notes,
    profile: {
      aliases: x.aliases.split(",").map((a) => a.trim()).filter(Boolean),
      birthday: x.birthday.trim() || undefined,
      ageNote: x.ageNote.trim() || undefined,
      phones: linesToChannels(x.phones),
      emails: linesToChannels(x.emails),
      socials: linesToSocials(x.socials),
      work,
      education: x.education.trim() || undefined,
      livingSituation: x.living.trim() || undefined,
      geography: x.geography.trim() || undefined,
      bio: x.bio.trim() || undefined,
      hideFromHome: draft.hideFromHome,
      addresses: draft.addresses
        .map(({ _key: _, ...a }) => ({
          kind: (a.kind || "other") as AddressKind,
          label: a.label?.trim() || undefined,
          line: a.line?.trim() || undefined,
          city: a.city?.trim() || undefined,
          country: a.country?.trim() || undefined,
          note: a.note?.trim() || undefined,
        }))
        .filter((a) => a.line || a.city || a.country || a.label || a.note),
    },
  }
}

/** The fields that already hold something: only these are drawn until the owner adds another. */
export function filledFields(draft: ProfileDraft): ProfileFieldId[] {
  return PROFILE_FIELDS.filter((id) => (id === "hideFromHome" ? draft.hideFromHome : draft.text[id].trim() !== ""))
}

/** True when the form differs from what is saved: the «Сохранить» button appears only then. */
export function isDirty(draft: ProfileDraft, saved: ProfileDraft): boolean {
  return JSON.stringify(draftToProfile(draft)) !== JSON.stringify(draftToProfile(saved))
}
