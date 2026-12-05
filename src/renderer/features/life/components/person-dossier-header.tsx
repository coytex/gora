"use client"

import { Mail, MapPin, Phone, Pencil, Trash2, X } from "../../../icons/gora"
import { EntityContextMenu, EntityMenuButton, type EntityAction } from "../../dashboard/life-actions"
import { Button } from "../../../components/ui/button"
import { IconAction } from "../../../components/ui/icon-action"
import { cn } from "../../../lib/utils"
import { translate, useT } from "../../../lib/i18n"
import type { PersonProfile } from "../../../../shared/person-profile"
import {
  formatDate,
  formatRelative,
  initials,
  isFollowUpDue,
  normalizeRelationship,
  parseTags,
  relationshipLabel,
} from "./person-utils"

export type PersonHeaderData = {
  name: string
  relationship: string
  email?: string | null
  phone?: string | null
  importance: number
  lastContactAt?: Date | string | number | null
  nextFollowUpAt?: Date | string | number | null
  tags?: string[] | string | null
  notes?: string | null
  profile?: PersonProfile | null
}

type PersonDossierHeaderProps = {
  person: PersonHeaderData
  /** gora-asset:// URL of the profile photo. */
  photoUrl?: string | null
  onPhotoPick?: (file: File) => void
  onPhotoRemove?: () => void
  photoBusy?: boolean
  onEditContacts?: () => void
  onLogContact?: () => void
  onDelete?: () => void
  /** Extra actions for the ⋯ menu / right-click on the header (delete is appended from `onDelete`). */
  actions?: EntityAction[]
  logging?: boolean
  deleting?: boolean
}

function priorityLabel(n: number): string {
  if (n >= 3) return translate("life.dossierHeader.priorityHigh")
  if (n === 2) return translate("life.dossierHeader.priorityMedium")
  return translate("life.dossierHeader.priorityNormal")
}

export function PersonDossierHeader({
  person,
  photoUrl,
  onPhotoPick,
  onPhotoRemove,
  photoBusy,
  onEditContacts,
  onLogContact,
  onDelete,
  actions = [],
  logging,
  deleting,
}: PersonDossierHeaderProps) {
  const t = useT()
  const menu: EntityAction[] = [
    ...(onEditContacts ? [{ id: "edit", label: t("life.dossierHeader.editContacts"), icon: <Pencil className="size-4" />, onSelect: onEditContacts }] : []),
    ...(onLogContact ? [{ id: "log", label: t("life.dossierHeader.logContact"), icon: <Phone className="size-4" />, disabled: logging, onSelect: onLogContact }] : []),
    ...actions,
    ...(onDelete ? [{ id: "delete", label: t("life.dossierHeader.deletePerson"), icon: <Trash2 className="size-4" />, destructive: true, separator: true, disabled: deleting, onSelect: onDelete }] : []),
  ]
  const relationship = normalizeRelationship(person.relationship)
  const due = isFollowUpDue(person.nextFollowUpAt)
  const tags = parseTags(person.tags)
  const mono = initials(person.name)
  const importance = Math.min(3, Math.max(1, person.importance || 1))
  const profile = person.profile ?? {}
  const email = profile.emails?.[0]?.value ?? person.email
  const phone = profile.phones?.[0]?.value ?? person.phone
  const telegram = profile.socials?.find(
    (s) => s.network.toLowerCase() === "telegram",
  )
  const workLine = [profile.work?.title, profile.work?.company]
    .filter(Boolean)
    .join(" · ")
  const place =
    profile.geography ||
    profile.addresses?.[0]?.city ||
    profile.addresses?.[0]?.line

  // Only what says something: a contact that happened, a date to reach out, a priority above normal.
  const stats = [
    person.lastContactAt ? { id: "last", label: t("life.dossierHeader.lastContact"), value: formatRelative(person.lastContactAt), due: false } : null,
    person.nextFollowUpAt ? { id: "next", label: t("life.dossierHeader.followUp"), value: formatDate(person.nextFollowUpAt), due } : null,
    importance >= 2 ? { id: "priority", label: t("life.dossierHeader.priority"), value: priorityLabel(importance), due: false } : null,
  ].filter((x): x is { id: string; label: string; value: string; due: boolean } => x !== null)

  return (
    <header className="people-dossier-header">
      <div className="relative flex items-start gap-4">
        <div className="group relative shrink-0">
          <label className={`people-dossier-mono overflow-hidden ${onPhotoPick ? "cursor-pointer" : ""}`} title={onPhotoPick ? (photoUrl ? t("life.dossierHeader.replacePhoto") : t("life.dossierHeader.addPhoto")) : undefined}>
            {photoUrl ? <img src={photoUrl} alt="" className="h-full w-full object-cover" /> : mono}
            {onPhotoPick && (
              <input type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/heic" className="hidden" disabled={photoBusy}
                onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; if (file) onPhotoPick(file) }} />
            )}
          </label>
          {photoUrl && onPhotoRemove && (
            <button type="button" aria-label={t("life.dossierHeader.removePhoto")} title={t("life.dossierHeader.removePhoto")} onClick={onPhotoRemove} disabled={photoBusy}
              className="absolute -right-1 -top-1 hidden size-5 items-center justify-center rounded-full bg-fill-3 text-muted-foreground hover:text-destructive group-hover:flex"><X className="size-3" /></button>
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="people-dossier-kicker">
                {relationshipLabel(relationship, t)}
              </p>
              <EntityContextMenu actions={menu}>
                <h2 className="people-dossier-name truncate">{person.name}</h2>
              </EntityContextMenu>
              {(workLine || profile.birthday || place) && (
                <p className="mt-1 text-caption text-muted-foreground">
                  {[workLine, profile.birthday ? t("life.dossierHeader.birthday", { date: profile.birthday }) : null, place]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {onEditContacts ? (
                <IconAction label={t("life.dossierHeader.editContacts")} className="size-8" onClick={onEditContacts}>
                  <Pencil />
                </IconAction>
              ) : null}
              {onLogContact ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 gap-2 border-0 bg-fill-2 shadow-none hover:bg-fill-3"
                  disabled={logging}
                  onClick={onLogContact}
                >
                  <Phone className="size-4" />
                  {t("life.dossierHeader.logContact")}
                </Button>
              ) : null}
              <EntityMenuButton actions={menu} className="size-8" />
            </div>
          </div>

          {stats.length > 0 ? (
            <div className="people-dossier-stats">
              {stats.map((stat) => (
                <div key={stat.id} className="people-dossier-stat">
                  <span className="people-dossier-stat-label">{stat.label}</span>
                  <span className={cn("people-dossier-stat-value", stat.due && "is-due")}>{stat.value}</span>
                </div>
              ))}
            </div>
          ) : null}

          {(email || phone || telegram || place) && (
            <div className="people-dossier-contact">
              {email ? (
                <span className="inline-flex items-center gap-2">
                  <Mail className="size-3 text-muted-foreground" />
                  {email}
                </span>
              ) : null}
              {phone ? (
                <span className="inline-flex items-center gap-2">
                  <Phone className="size-3 text-muted-foreground" />
                  {phone}
                </span>
              ) : null}
              {telegram ? (
                <span className="inline-flex items-center gap-2">
                  {telegram.handle}
                </span>
              ) : null}
              {place ? (
                <span className="inline-flex items-center gap-2">
                  <MapPin className="size-3 text-muted-foreground" />
                  {place}
                </span>
              ) : null}
            </div>
          )}

          {tags.length > 0 ? (
            <div className="people-dossier-tags">
              {tags.map((t) => (
                <span key={t} className="people-dossier-tag">
                  {t}
                </span>
              ))}
            </div>
          ) : null}

          {profile.bio?.trim() ? (
            <p className="people-dossier-notes">{profile.bio.trim()}</p>
          ) : null}
        </div>
      </div>
    </header>
  )
}
