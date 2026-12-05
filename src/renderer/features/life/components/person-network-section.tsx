"use client"

import { useMemo, useState } from "react"
import { ExternalLink, Pencil, Trash2, UserPlus } from "../../../icons/gora"
import { Button } from "../../../components/ui/button"
import { IconAction } from "../../../components/ui/icon-action"
import { Input } from "../../../components/ui/input"
import { SearchableSelect } from "../../../components/ui/search-combobox"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../../components/ui/select"
import { EntityContextMenu, EntityMenuButton, useDeferredDelete, type EntityAction } from "../../dashboard/life-actions"
import {
  PERSON_LINK_RELATIONS,
  type PersonLinkRelation,
} from "../../../../shared/person-profile"
import { useT } from "../../../lib/i18n"
import { initials, linkRelationLabel as personLinkRelationLabel, relationshipLabel } from "./person-utils"

export type PersonLinkRow = {
  id: string
  fromPersonId: string
  toPersonId: string
  relation: string
  note: string | null
  direction: "out" | "in"
  peerId: string
  peerName: string
  peerRelationship: string
}

type PersonOption = {
  id: string
  name: string
  relationship: string
}

type PersonNetworkSectionProps = {
  personId: string
  links: PersonLinkRow[]
  people: PersonOption[]
  creating?: boolean
  deleting?: boolean
  onCreate: (input: {
    toPersonId: string
    relation: PersonLinkRelation
    note?: string
  }) => void
  /** Performs the delete (called when the undo toast expires). */
  onDelete: (linkId: string) => Promise<unknown> | void
  onUpdate?: (input: { id: string; relation: PersonLinkRelation; note: string | null }) => void
  onOpenPerson?: (personId: string) => void
}

function RelationSelect({ value, onChange }: { value: PersonLinkRelation; onChange: (v: PersonLinkRelation) => void }) {
  const t = useT()
  return (
    <Select value={value} onValueChange={(v) => onChange(v as PersonLinkRelation)}>
      <SelectTrigger aria-label={t("life.network.relationAria")}><SelectValue /></SelectTrigger>
      <SelectContent>
        {PERSON_LINK_RELATIONS.map((r) => <SelectItem key={r} value={r}>{personLinkRelationLabel(r)}</SelectItem>)}
      </SelectContent>
    </Select>
  )
}

const FAMILY = new Set(["parent", "child", "sibling", "relative"])
const CLOSE = new Set(["partner", "ex", "friend"])

export function PersonNetworkSection({
  personId,
  links,
  people,
  creating,
  onCreate,
  onDelete,
  onUpdate,
  onOpenPerson,
}: PersonNetworkSectionProps) {
  const t = useT()
  const { hiddenIds, remove } = useDeferredDelete("person-links")
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editRelation, setEditRelation] = useState<PersonLinkRelation>("friend")
  const [editNote, setEditNote] = useState("")
  const [toPersonId, setToPersonId] = useState("")
  const [relation, setRelation] = useState<PersonLinkRelation>("friend")
  const [note, setNote] = useState("")
  const [showAdd, setShowAdd] = useState(false)

  const candidates = useMemo(
    () => people.filter((p) => p.id !== personId),
    [people, personId],
  )

  const shown = links.filter((l) => !hiddenIds.has(l.id))
  const relatives = shown.filter((l) => FAMILY.has(l.relation))
  const close = shown.filter((l) => CLOSE.has(l.relation))
  const other = shown.filter(
    (l) => !FAMILY.has(l.relation) && !CLOSE.has(l.relation),
  )

  function handleAdd() {
    if (!toPersonId || creating) return
    onCreate({
      toPersonId,
      relation,
      note: note.trim() || undefined,
    })
    setToPersonId("")
    setNote("")
    setShowAdd(false)
  }

  function actionsFor(link: PersonLinkRow): EntityAction[] {
    return [
      { id: "open", label: t("life.network.openDossier"), icon: <ExternalLink className="size-4" />, hidden: !onOpenPerson, onSelect: () => onOpenPerson?.(link.peerId) },
      {
        id: "edit", label: t("life.network.editLink"), icon: <Pencil className="size-4" />, hidden: !onUpdate,
        onSelect: () => { setEditingId(link.id); setEditRelation(link.relation as PersonLinkRelation); setEditNote(link.note ?? "") },
      },
      {
        id: "delete", label: t("life.network.deleteLink"), icon: <Trash2 className="size-4" />, destructive: true, separator: true,
        onSelect: () => void remove({ id: link.id, label: t("life.network.linkWith", { name: link.peerName }), run: () => onDelete(link.id) }),
      },
    ]
  }

  function renderGroup(title: string, rows: PersonLinkRow[]) {
    if (rows.length === 0) return null
    return (
      <div className="space-y-2">
        <div className="text-meta text-muted-foreground">
          {title}
        </div>
        <ul className="space-y-1">
          {rows.map((link) => editingId === link.id ? (
            <li key={link.id} className="people-block space-y-2 p-3">
              <div className="text-caption font-medium">{link.peerName}</div>
              <div className="grid gap-2 sm:grid-cols-[10rem_1fr]">
                <RelationSelect value={editRelation} onChange={setEditRelation} />
                <Input value={editNote} onChange={(e) => setEditNote(e.target.value)} placeholder={t("life.network.notePlaceholder")} />
              </div>
              <div className="flex justify-end gap-2">
                <Button type="button" size="sm" variant="ghost" onClick={() => setEditingId(null)}>{t("common.cancel")}</Button>
                <Button type="button" size="sm" onClick={() => { onUpdate?.({ id: link.id, relation: editRelation, note: editNote.trim() || null }); setEditingId(null) }}>{t("common.save")}</Button>
              </div>
            </li>
          ) : (
            <EntityContextMenu key={link.id} actions={actionsFor(link)}>
            <li
              className="group flex items-center gap-3 rounded-xl px-1.5 py-1.5 hover:bg-fill-1"
            >
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center gap-3 text-left"
                onClick={() => onOpenPerson?.(link.peerId)}
              >
                <span className="flex size-8 shrink-0 items-center justify-center rounded-[9px] bg-fill-2 text-meta">
                  {initials(link.peerName)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-caption font-medium">
                    {link.peerName}
                  </span>
                  <span className="block truncate text-meta text-muted-foreground">
                    {personLinkRelationLabel(link.relation)}
                    {link.direction === "in" ? ` · ${t("life.network.fromTheirSide")}` : ""}
                    {link.note ? ` · ${link.note}` : ""}
                    {" · "}
                    {relationshipLabel(link.peerRelationship, t)}
                  </span>
                </span>
              </button>
              <EntityMenuButton actions={actionsFor(link)} className="opacity-0 group-hover:opacity-100" />
            </li>
            </EntityContextMenu>
          ))}
        </ul>
      </div>
    )
  }

  return (
    <section className="space-y-4">
      <div className="flex items-end justify-between gap-3">
        <div>
          <div className="people-dossier-section-title">
            {t("life.network.title")}
          </div>
        </div>
        <IconAction label={t("life.network.linkPerson")} className="size-8" pressed={showAdd} onClick={() => setShowAdd((v) => !v)}>
          <UserPlus />
        </IconAction>
      </div>

      {showAdd ? (
        <div className="people-block space-y-2 p-3">
          <div className="grid gap-2 sm:grid-cols-[1fr_8.5rem]">
            <SearchableSelect
              value={toPersonId || null}
              onChange={setToPersonId}
              options={candidates.map((p) => ({ value: p.id, label: p.name, description: relationshipLabel(p.relationship, t) }))}
              placeholder={t("life.network.choosePerson")}
              searchPlaceholder={t("life.network.name")}
              emptyMessage={t("life.network.nobodyFound")}
            />
            <RelationSelect value={relation} onChange={setRelation} />
          </div>
          <Input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t("life.network.notePlaceholder")}
          />
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setShowAdd(false)}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!toPersonId || creating}
              onClick={handleAdd}
            >
              {creating ? t("life.network.linking") : t("life.network.link")}
            </Button>
          </div>
        </div>
      ) : null}

      {shown.length === 0 ? null : (
        <div className="space-y-4">
          {renderGroup(t("life.network.family"), relatives)}
          {renderGroup(t("life.network.close"), close)}
          {renderGroup(t("life.network.others"), other)}
        </div>
      )}
    </section>
  )
}
