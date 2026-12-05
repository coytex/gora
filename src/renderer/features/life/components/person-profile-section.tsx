"use client"

import { useEffect, useMemo, useState } from "react"
import { Plus, Trash2 } from "../../../icons/gora"
import { Button } from "../../../components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../../../components/ui/dropdown-menu"
import { Input } from "../../../components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../../components/ui/select"
import { Switch } from "../../../components/ui/switch"
import { Textarea } from "../../../components/ui/textarea"
import { useT } from "../../../lib/i18n"
import { ADDRESS_KINDS, type AddressKind, type PersonProfile } from "../../../../shared/person-profile"
import {
  draftToProfile,
  emptyAddress,
  filledFields,
  isDirty,
  profileToDraft,
  PROFILE_FIELDS,
  type AddressDraft,
  type ProfileDraft,
  type ProfileFieldId,
  type TextFieldId,
} from "./person-profile-draft"

type PersonProfileSectionProps = {
  profile: PersonProfile
  notes?: string
  saving?: boolean
  onSave: (profile: PersonProfile, notes?: string) => void
}

/** How a field is typed into: several lines (one entry per line) or free text; the rest is one line. */
const MULTILINE: Partial<Record<TextFieldId, "lines" | "area">> = { phones: "lines", emails: "lines", socials: "lines", bio: "area", notes: "area" }

/**
 * The dossier facts. Only what is filled in is drawn; every other fact waits behind
 * «Добавить сведение», and «Сохранить» appears once something has changed.
 */
export function PersonProfileSection({ profile, notes = "", saving, onSave }: PersonProfileSectionProps) {
  const t = useT()
  const saved = useMemo(() => profileToDraft(profile, notes), [profile, notes])
  const [draft, setDraft] = useState<ProfileDraft>(saved)
  const [opened, setOpened] = useState<ProfileFieldId[]>([])
  const [focusId, setFocusId] = useState<ProfileFieldId | null>(null)

  // A fresh profile from the server replaces the form; what was opened by hand folds again.
  useEffect(() => {
    setDraft(saved)
    setOpened([])
    setFocusId(null)
  }, [saved])

  const filled = useMemo(() => filledFields(saved), [saved])
  const shown = PROFILE_FIELDS.filter((id) => filled.includes(id) || opened.includes(id))
  const hidden = PROFILE_FIELDS.filter((id) => !shown.includes(id))
  const dirty = isDirty(draft, saved)

  const setText = (id: TextFieldId, value: string) => setDraft((d) => ({ ...d, text: { ...d.text, [id]: value } }))
  const patchAddress = (index: number, patch: Partial<AddressDraft>) =>
    setDraft((d) => ({ ...d, addresses: d.addresses.map((a, i) => (i === index ? { ...a, ...patch } : a)) }))
  const open = (id: ProfileFieldId) => { setOpened((list) => [...list, id]); setFocusId(id) }

  function handleSave() {
    const next = draftToProfile(draft)
    onSave(next.profile, next.notes)
  }

  const row = (id: ProfileFieldId) => {
    if (id === "hideFromHome") {
      return (
        <label key={id} className="people-fact-row">
          <span className="people-fact-label">{t("life.profile.field.hideFromHome")}</span>
          <span className="flex items-center justify-between gap-3">
            <span className="text-meta text-muted-foreground">{t("life.profile.hideFromHomeHint")}</span>
            <Switch checked={draft.hideFromHome} onCheckedChange={(v) => setDraft((d) => ({ ...d, hideFromHome: v }))} />
          </span>
        </label>
      )
    }
    const kind = MULTILINE[id]
    const common = {
      value: draft.text[id],
      onChange: (e: { target: { value: string } }) => setText(id, e.target.value),
      placeholder: t(`life.profile.hint.${id}`),
      "aria-label": t(`life.profile.field.${id}`),
      autoFocus: focusId === id,
    }
    return (
      <div key={id} className="people-fact-row">
        <span className="people-fact-label">{t(`life.profile.field.${id}`)}</span>
        {kind === "lines" ? <Textarea {...common} className="min-h-[56px] font-mono text-caption" />
          : kind === "area" ? <Textarea {...common} className="min-h-[64px]" />
            : <Input {...common} />}
      </div>
    )
  }

  return (
    <section className="space-y-3">
      {shown.map(row)}

      {draft.addresses.map((addr, i) => (
        <div key={addr._key} className="people-fact-row">
          <span className="people-fact-label">{t("life.profile.field.address")}</span>
          <div className="grid gap-2 sm:grid-cols-[7rem_1fr_1fr_auto]">
            <Select value={addr.kind ?? "other"} onValueChange={(value) => patchAddress(i, { kind: value as AddressKind })}>
              <SelectTrigger aria-label={t("life.profile.addressType")}><SelectValue /></SelectTrigger>
              <SelectContent>
                {ADDRESS_KINDS.map((k) => <SelectItem key={k} value={k}>{t(`life.profile.addressKind.${k === "other" ? "misc" : k}`)}</SelectItem>)}
              </SelectContent>
            </Select>
            <Input autoFocus={!addr.line && !addr.city && i === draft.addresses.length - 1} value={addr.line ?? ""} onChange={(e) => patchAddress(i, { line: e.target.value })} placeholder={t("life.profile.street")} />
            <Input value={addr.city ?? ""} onChange={(e) => patchAddress(i, { city: e.target.value })} placeholder={t("life.profile.city")} />
            <button
              type="button"
              className="flex size-9 items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/5 hover:text-destructive"
              onClick={() => setDraft((d) => ({ ...d, addresses: d.addresses.filter((_, idx) => idx !== i) }))}
              aria-label={t("life.profile.deleteAddress")}
            >
              <Trash2 className="size-4" />
            </button>
            <Input value={addr.country ?? ""} onChange={(e) => patchAddress(i, { country: e.target.value })} placeholder={t("life.profile.country")} className="sm:col-span-2" />
            <Input value={addr.note ?? ""} onChange={(e) => patchAddress(i, { note: e.target.value })} placeholder={t("life.profile.note")} className="sm:col-span-2" />
          </div>
        </div>
      ))}

      <div className="flex items-center justify-between gap-3">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="sm" className="-ml-2 gap-1.5 text-muted-foreground">
              <Plus className="size-4" />
              {t("life.profile.addFact")}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {hidden.map((id) => (
              <DropdownMenuItem key={id} onSelect={() => open(id)}>{t(`life.profile.field.${id}`)}</DropdownMenuItem>
            ))}
            <DropdownMenuItem onSelect={() => setDraft((d) => ({ ...d, addresses: [...d.addresses, emptyAddress()] }))}>
              {t("life.profile.field.address")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {dirty ? (
          <Button type="button" size="sm" onClick={handleSave} disabled={saving}>
            {saving ? t("life.profile.saving") : t("life.profile.save")}
          </Button>
        ) : null}
      </div>
    </section>
  )
}
