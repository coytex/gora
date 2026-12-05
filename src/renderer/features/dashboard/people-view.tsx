"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { useAtom } from "jotai"
import { Eye, Pencil, Phone, Plus, Search, Star, Trash2, UserPlus, Users, X } from "../../icons/gora"
import { toast } from "sonner"
import { trpc, trpcClient } from "../../lib/trpc"
import { useT } from "../../lib/i18n"
import { Button } from "../../components/ui/button"
import { Input } from "../../components/ui/input"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "../../components/ui/dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select"
import { EntityContextMenu, EntityMenuButton, useDeferredDelete, type EntityAction } from "./life-actions"
import { cn } from "../../lib/utils"
import { selectedPersonIdAtom } from "../agents/atoms"
import {
  DashboardHeader,
  DashHeaderNewButton,
} from "./dashboard-header"
import { DateField } from "./time-field"
import { PersonDossierHeader } from "../life/components/person-dossier-header"
import { PersonBoard } from "../life/components/person-board"
import { PersonTimeline } from "../life/components/person-timeline"
import { PersonMemorySection } from "../life/components/person-memory-section"
import { PersonProfileSection } from "../life/components/person-profile-section"
import { PersonNetworkSection } from "../life/components/person-network-section"
import { PersonEntityLinksSection } from "../life/components/person-entity-links-section"
import { downscaleImage } from "../life/components/person-photo"
import {
  parsePersonProfile,
  type PersonProfile,
} from "../../../shared/person-profile"
import {
  RELATIONSHIP_VALUES,
  dateInputToTimestamp,
  formatDate,
  initials,
  isFollowUpDue,
  normalizeRelationship,
  parseTags,
  parseTagsInput,
  relationshipLabel,
  toDateInputValue,
  type Relationship,
} from "../life/components/person-utils"

type RelationshipFilter = "all" | Relationship

type PersonFormState = {
  name: string
  relationship: Relationship
  email: string
  phone: string
  tags: string
  importance: number
  nextFollowUpAt: string
}

const RELATIONSHIPS: Relationship[] = [...RELATIONSHIP_VALUES]

function RelationshipSelect({ value, onChange, includeAll, className }: { value: string; onChange: (v: string) => void; includeAll?: boolean; className?: string }) {
  const t = useT()
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className={className} aria-label={t("hub.people.whoIsThis")}>
        {includeAll
          ? <SelectValue>{value === "all" ? t("hub.people.whoIsThis") : relationshipLabel(value as Relationship, t)}</SelectValue>
          : <SelectValue />}
      </SelectTrigger>
      <SelectContent>
        {includeAll && <SelectItem value="all">{t("hub.people.all")}</SelectItem>}
        {RELATIONSHIPS.map((r) => <SelectItem key={r} value={r}>{relationshipLabel(r, t)}</SelectItem>)}
      </SelectContent>
    </Select>
  )
}

const emptyForm: PersonFormState = {
  name: "",
  relationship: "other",
  email: "",
  phone: "",
  tags: "",
  importance: 1,
  nextFollowUpAt: "",
}

function personToForm(person: {
  name: string
  relationship: string
  email: string | null
  phone: string | null
  tags: string | string[]
  importance: number
  nextFollowUpAt: Date | string | number | null
}): PersonFormState {
  return {
    name: person.name,
    relationship: normalizeRelationship(person.relationship),
    email: person.email ?? "",
    phone: person.phone ?? "",
    tags: parseTags(person.tags).join(", "),
    importance: Math.min(3, Math.max(1, person.importance || 1)),
    nextFollowUpAt: toDateInputValue(person.nextFollowUpAt),
  }
}

export function PeopleView() {
  const t = useT()
  const utils = trpc.useUtils()

  const [search, setSearch] = useState("")
  const [relationshipFilter, setRelationshipFilter] =
    useState<RelationshipFilter>("all")
  const [followUpsOnly, setFollowUpsOnly] = useState(false)
  const [selectedId, setSelectedId] = useAtom(selectedPersonIdAtom)
  const [showCreate, setShowCreate] = useState(false)
  const [showContactEditor, setShowContactEditor] = useState(false)
  const [createForm, setCreateForm] = useState<PersonFormState>(emptyForm)
  const [editForm, setEditForm] = useState<PersonFormState>(emptyForm)

  const { hiddenIds: hiddenPeople, remove: removePerson } = useDeferredDelete("people")
  const { data: allPeople = [], isLoading } = trpc.people.list.useQuery()
  const people = useMemo(() => allPeople.filter((p) => !hiddenPeople.has(p.id)), [allPeople, hiddenPeople])
  const { data: followUpsDue = [] } = trpc.people.followUpsDue.useQuery()

  const dossierQuery = trpc.people.getDossier.useQuery(
    { personId: selectedId! },
    {
      enabled: !!selectedId,
      retry: false,
    },
  )

  const { data: selectedPersonFallback } = trpc.people.get.useQuery(
    { id: selectedId! },
    { enabled: !!selectedId && !dossierQuery.data?.person },
  )

  const { data: interactionsFallback = [] } =
    trpc.people.interactionsList.useQuery(
      { personId: selectedId! },
      { enabled: !!selectedId && !dossierQuery.data },
    )

  const { data: boardFallback = [] } = trpc.people.boardList.useQuery(
    { personId: selectedId! },
    { enabled: !!selectedId && !dossierQuery.data, retry: false },
  )

  const selectedPerson =
    dossierQuery.data?.person ?? selectedPersonFallback ?? null
  const boardItems = dossierQuery.data?.board ?? boardFallback
  const interactions =
    dossierQuery.data?.interactions ?? interactionsFallback
  const neighborhood = dossierQuery.data?.neighborhood
  const links = dossierQuery.data?.links ?? []
  const refreshPhoto = () => {
    void utils.people.list.invalidate()
    if (selectedId) void utils.people.getDossier.invalidate({ personId: selectedId })
  }
  const photoSet = trpc.people.photoSet.useMutation({ onSuccess: refreshPhoto, onError: (e) => toast.error(e.message) })
  const photoRemove = trpc.people.photoRemove.useMutation({ onSuccess: refreshPhoto, onError: (e) => toast.error(e.message) })
  const graphAvailable = dossierQuery.data != null && !dossierQuery.isError

  const selectedProfile: PersonProfile = useMemo(() => {
    if (!selectedPerson) return {}
    const raw = (selectedPerson as { profile?: PersonProfile | string })
      .profile
    if (raw && typeof raw === "object") return raw
    return parsePersonProfile(raw)
  }, [selectedPerson])

  // Hydrate the edit form only when switching people or while the editor is
  // closed — a background refetch must not clobber in-progress edits.
  const hydratedPersonIdRef = useRef<string | null>(null)
  useEffect(() => {
    if (!selectedPerson) return
    const personId = (selectedPerson as { id: string }).id
    if (showContactEditor && hydratedPersonIdRef.current === personId) return
    hydratedPersonIdRef.current = personId
    setEditForm(personToForm(selectedPerson as Parameters<typeof personToForm>[0]))
  }, [selectedPerson, showContactEditor])

  useEffect(() => {
    if (
      selectedId &&
      people.length > 0 &&
      !people.some((p) => p.id === selectedId)
    ) {
      setSelectedId(null)
      setShowContactEditor(false)
    }
  }, [people, selectedId])

  const invalidatePeople = () => {
    void utils.people.list.invalidate()
    void utils.people.followUpsDue.invalidate()
    if (selectedId) {
      void utils.people.get.invalidate({ id: selectedId })
      void utils.people.getDossier.invalidate({ personId: selectedId })
      void utils.people.boardList.invalidate({ personId: selectedId })
      void utils.people.interactionsList.invalidate({ personId: selectedId })
    }
  }

  const createPerson = trpc.people.create.useMutation({
    onSuccess: (person) => {
      invalidatePeople()
      setShowCreate(false)
      setCreateForm(emptyForm)
      setSelectedId(person.id)
      toast.success(t("hub.people.added"))
    },
    onError: (err) => toast.error(err.message || t("hub.people.addFailed")),
  })

  const updatePerson = trpc.people.update.useMutation({
    onSuccess: () => {
      invalidatePeople()
    },
    onError: (err) => toast.error(err.message || t("hub.people.saveFailed")),
  })

  const addInteraction = trpc.people.interactionAdd.useMutation({
    onSuccess: () => invalidatePeople(),
    onError: (err) => toast.error(err.message || t("hub.people.recordFailed")),
  })

  const updateInteraction = trpc.people.interactionUpdate.useMutation({
    onSuccess: () => invalidatePeople(),
    onError: (err) => toast.error(err.message || t("hub.people.entrySaveFailed")),
  })

  const boardCreate = trpc.people.boardCreate.useMutation({
    onSuccess: () => {
      invalidatePeople()
      toast.success(t("hub.people.cardAdded"))
    },
    onError: (err) => toast.error(err.message || t("hub.people.cardAddFailed")),
  })

  const boardUpdate = trpc.people.boardUpdate.useMutation({
    onSuccess: () => invalidatePeople(),
    onError: (err) => toast.error(err.message || t("hub.people.cardUpdateFailed")),
  })

  const updateProfile = trpc.people.update.useMutation({
    onSuccess: () => {
      invalidatePeople()
      toast.success(t("hub.people.dossierSaved"))
    },
    onError: (err) => toast.error(err.message || t("hub.people.dossierSaveFailed")),
  })

  const linkCreate = trpc.people.linkCreate.useMutation({
    onSuccess: () => {
      invalidatePeople()
      toast.success(t("hub.people.linkAdded"))
    },
    onError: (err) => toast.error(err.message || t("hub.people.linkFailed")),
  })

  const linkUpdate = trpc.people.linkUpdate.useMutation({
    onSuccess: () => invalidatePeople(),
    onError: (err) => toast.error(err.message || t("hub.people.linkUpdateFailed")),
  })

  const followUpIds = useMemo(
    () => new Set(followUpsDue.map((p) => p.id)),
    [followUpsDue],
  )

  const filteredPeople = useMemo(() => {
    const q = search.trim().toLowerCase()
    return people.filter((person) => {
      if (followUpsOnly && !followUpIds.has(person.id)) return false
      if (
        relationshipFilter !== "all" &&
        normalizeRelationship(person.relationship) !== relationshipFilter
      ) {
        return false
      }
      if (!q) return true
      const tags = parseTags(person.tags).join(" ").toLowerCase()
      return (
        person.name.toLowerCase().includes(q) ||
        (person.email ?? "").toLowerCase().includes(q) ||
        (person.phone ?? "").toLowerCase().includes(q) ||
        (person.notes ?? "").toLowerCase().includes(q) ||
        person.relationship.toLowerCase().includes(q) ||
        tags.includes(q)
      )
    })
  }, [people, search, relationshipFilter, followUpsOnly, followUpIds])

  function openCreate() {
    setShowCreate(true)
    setCreateForm(emptyForm)
  }

  function handleCreate() {
    const name = createForm.name.trim()
    if (!name || createPerson.isPending) return

    const nextFollowUpAt = dateInputToTimestamp(createForm.nextFollowUpAt)
    createPerson.mutate({
      name,
      relationship: createForm.relationship,
      email: createForm.email.trim() || undefined,
      phone: createForm.phone.trim() || undefined,
      tags: parseTagsInput(createForm.tags),
      importance: createForm.importance,
      ...(nextFollowUpAt !== undefined ? { nextFollowUpAt } : {}),
    })
  }

  function handleSaveContacts() {
    if (!selectedId || updatePerson.isPending) return
    const name = editForm.name.trim()
    if (!name) {
      toast.error(t("hub.people.nameRequired"))
      return
    }

    const nextFollowUpAt = dateInputToTimestamp(editForm.nextFollowUpAt)
    updatePerson.mutate(
      {
        id: selectedId,
        name,
        relationship: editForm.relationship,
        email: editForm.email.trim() || null,
        phone: editForm.phone.trim() || null,
        tags: parseTagsInput(editForm.tags),
        importance: editForm.importance,
        nextFollowUpAt: nextFollowUpAt ?? null,
      },
      {
        onSuccess: () => {
          toast.success(t("hub.people.saved"))
          setShowContactEditor(false)
        },
      },
    )
  }

  function handleSaveProfile(profile: PersonProfile, notes?: string) {
    if (!selectedId || updateProfile.isPending) return
    updateProfile.mutate({
      id: selectedId,
      profile,
      ...(notes !== undefined ? { notes } : {}),
    })
  }

  /** Deferred delete: hidden now, deleted (with the dossier) when the undo toast expires. */
  function deletePersonById(id: string, name: string) {
    if (selectedId === id) {
      setSelectedId(null)
      setShowContactEditor(false)
    }
    void removePerson({
      id,
      label: `«${name}»`,
      description: t("hub.people.withDossier"),
      run: () => trpcClient.people.delete.mutate({ id }),
      onDone: () => { void utils.people.invalidate() },
    })
  }

  function handleDeletePerson() {
    if (!selectedId || !selectedPerson) return
    deletePersonById(selectedId, selectedPerson.name)
  }

  function logContact(personId: string) {
    if (addInteraction.isPending) return
    addInteraction.mutate(
      {
        personId,
        type: "note",
        summary: t("hub.people.contactSummary"),
        happenedAt: Date.now(),
      },
      {
        onSuccess: () => toast.success(t("hub.people.contactLogged")),
      },
    )
  }

  function handleLogContact() {
    if (!selectedId || updatePerson.isPending) return
    logContact(selectedId)
  }

  function personActions(person: { id: string; name: string }): EntityAction[] {
    return [
      { id: "open", label: t("hub.people.openDossier"), icon: <Eye className="size-4" />, hidden: selectedId === person.id, onSelect: () => { setSelectedId(person.id); setShowContactEditor(false) } },
      { id: "edit", label: t("hub.people.editContacts"), icon: <Pencil className="size-4" />, onSelect: () => { setSelectedId(person.id); setShowContactEditor(true) } },
      { id: "log", label: t("hub.people.logContact"), icon: <Phone className="size-4" />, disabled: addInteraction.isPending, onSelect: () => logContact(person.id) },
      { id: "delete", label: t("common.delete"), icon: <Trash2 className="size-4" />, destructive: true, separator: true, onSelect: () => deletePersonById(person.id, person.name) },
    ]
  }

  const tags = selectedPerson
    ? parseTags(selectedPerson.tags as string | string[])
    : []

  return (
    <div className="people-scope flex h-full flex-col overflow-hidden">
      <DashboardHeader
        title={t("hub.people.title")}
        meta={
          people.length > 0 ? (
            <span className="tabular-nums">{people.length}</span>
          ) : null
        }
        actions={<DashHeaderNewButton onClick={openCreate} />}
      />

      <Dialog open={showCreate} onOpenChange={(open) => { if (!open && !createPerson.isPending) { setShowCreate(false); setCreateForm(emptyForm) } }}>
        <DialogContent className="people-scope max-w-md">
          <DialogHeader><DialogTitle>{t("hub.people.newPerson")}</DialogTitle></DialogHeader>
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (createForm.name.trim() && !createPerson.isPending) handleCreate() }}>
            <div className="grid gap-2 sm:grid-cols-2">
              <Input
                value={createForm.name}
                onChange={(e) => setCreateForm((f) => ({ ...f, name: e.target.value }))}
                placeholder={t("hub.people.name")}
                autoFocus
              />
              <RelationshipSelect
                value={createForm.relationship}
                onChange={(v) => setCreateForm((f) => ({ ...f, relationship: v as Relationship }))}
              />
              <Input
                value={createForm.email}
                onChange={(e) => setCreateForm((f) => ({ ...f, email: e.target.value }))}
                placeholder={t("hub.people.email")}
                type="email"
              />
              <Input
                value={createForm.phone}
                onChange={(e) => setCreateForm((f) => ({ ...f, phone: e.target.value }))}
                placeholder={t("hub.people.phone")}
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" size="sm" onClick={() => { setShowCreate(false); setCreateForm(emptyForm) }} disabled={createPerson.isPending}>
                {t("common.cancel")}
              </Button>
              <Button type="submit" size="sm" disabled={!createForm.name.trim() || createPerson.isPending}>
                {createPerson.isPending ? t("hub.people.adding") : t("common.add")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <div className="flex min-h-0 flex-1">
        <aside className="people-aside">
          <div className="relative mb-2.5">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("common.search")}
              aria-label={t("common.search")}
              className="h-8 rounded-xl border-0 bg-fill-1 py-0 pl-8 pr-2 text-caption shadow-none"
            />
          </div>
          <div className="-ml-1 mb-3 flex flex-wrap items-center gap-0.5" role="group">
            <button
              type="button"
              aria-pressed={relationshipFilter === "all" && !followUpsOnly}
              title={relationshipFilter !== "all" || followUpsOnly ? t("hub.people.resetFilters") : undefined}
              onClick={() => {
                setRelationshipFilter("all")
                setFollowUpsOnly(false)
              }}
              className={cn("people-chip", relationshipFilter === "all" && !followUpsOnly && "is-active")}
            >
              {t("hub.people.all")}
            </button>
            <button
              type="button"
              aria-pressed={followUpsOnly}
              onClick={() => setFollowUpsOnly((v) => !v)}
              className={cn("people-chip", followUpsOnly && "is-active")}
            >
              {t("hub.people.followUpDue")}
              {followUpsDue.length > 0 ? (
                <span className="people-chip-count">{followUpsDue.length}</span>
              ) : null}
            </button>
            <RelationshipSelect
              includeAll
              value={relationshipFilter}
              onChange={(v) => setRelationshipFilter(v as RelationshipFilter)}
              className={cn(
                "people-chip h-[26px] w-auto gap-1 rounded-full border-0 bg-transparent px-2.5 py-0 text-caption shadow-none hover:bg-transparent",
                relationshipFilter !== "all" && "is-active",
              )}
            />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin scrollbar-thumb-muted-foreground/20 scrollbar-track-transparent">
            {isLoading ? (
              <div className="px-2 py-10 text-center text-caption text-muted-foreground">
                {t("common.loading")}
              </div>
            ) : filteredPeople.length === 0 ? (
              <div className="flex flex-col items-center gap-2 px-2 py-16 text-center">
                <Users className="size-5 text-muted-foreground" />
                <div className="text-caption font-medium">
                  {people.length === 0 ? t("hub.people.emptyTitle") : t("hub.people.nothingFound")}
                </div>
                <p className="text-meta leading-relaxed text-muted-foreground">
                  {people.length === 0
                    ? t("hub.people.emptyHint")
                    : t("hub.people.nothingFoundHint")}
                </p>
                {people.length === 0 ? (
                  <Button
                    type="button"
                    size="sm"
                    className="mt-1 gap-1"
                    onClick={openCreate}
                  >
                    <Plus className="size-4" />
                    {t("hub.people.newPerson")}
                  </Button>
                ) : null}
              </div>
            ) : (
              filteredPeople.map((person) => {
                const due = isFollowUpDue(person.nextFollowUpAt)
                const isSelected = selectedId === person.id
                const rel = relationshipLabel(
                  normalizeRelationship(person.relationship),
                  t,
                )
                const actions = personActions(person)
                return (
                  <EntityContextMenu key={person.id} actions={actions}>
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      setSelectedId(person.id)
                      setShowContactEditor(false)
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault()
                        setSelectedId(person.id)
                        setShowContactEditor(false)
                      }
                    }}
                    className={cn(
                      "people-list-item group cursor-pointer",
                      isSelected && "is-selected",
                    )}
                  >
                    <div
                      className={cn(
                        "people-list-avatar",
                        due && "is-due",
                      )}
                    >
                      {(person as { photoUrl?: string | null }).photoUrl
                        ? <img src={(person as { photoUrl?: string | null }).photoUrl!} alt="" className="h-full w-full object-cover" />
                        : initials(person.name)}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="people-list-name">
                        <span>{person.name}</span>
                        {person.importance >= 3 ? (
                          <Star className="size-3 shrink-0 text-muted-foreground/60" aria-label={t("hub.people.important")} />
                        ) : null}
                      </div>
                      <div className="people-list-meta">
                        <span>{rel}</span>
                        {person.nextFollowUpAt && due ? (
                          <>
                            <span className="mx-1">·</span>
                            <span className="is-due">{formatDate(person.nextFollowUpAt)}</span>
                          </>
                        ) : null}
                      </div>
                    </div>
                    <EntityMenuButton actions={actions} className="size-6 opacity-0 group-hover:opacity-100" />
                  </div>
                  </EntityContextMenu>
                )
              })
            )}
          </div>
        </aside>

        <section className="min-w-0 flex-1 overflow-y-auto scrollbar-thin scrollbar-thumb-muted-foreground/20 scrollbar-track-transparent">
          {!selectedId || !selectedPerson ? (
            <div className="flex h-full flex-col items-center justify-center gap-1.5 px-6 pb-16 text-center">
              <Users className="mb-1 size-5 text-muted-foreground" />
              <p className="text-caption font-medium text-foreground">
                {t("hub.people.selectPerson")}
              </p>
              <p className="max-w-xs text-meta leading-relaxed text-muted-foreground">
                {t("hub.people.selectHint")}
              </p>
            </div>
          ) : (
            <div className="people-dossier">
              <PersonDossierHeader
                person={{
                  name: selectedPerson.name,
                  relationship: selectedPerson.relationship,
                  email: selectedPerson.email,
                  phone: selectedPerson.phone,
                  importance: selectedPerson.importance,
                  lastContactAt: selectedPerson.lastContactAt,
                  nextFollowUpAt: selectedPerson.nextFollowUpAt,
                  tags,
                  notes: selectedPerson.notes,
                  profile: selectedProfile,
                }}
                photoUrl={(dossierQuery.data?.person as { photoUrl?: string | null } | undefined)?.photoUrl
                  ?? (selectedPerson as { photoUrl?: string | null }).photoUrl ?? null}
                photoBusy={photoSet.isPending || photoRemove.isPending}
                onPhotoPick={(file) => {
                  if (!selectedId) return
                  void downscaleImage(file).then(
                    (image) => photoSet.mutate({ personId: selectedId, dataBase64: image.base64, mime: image.mime }),
                    () => toast.error(t("hub.people.imageFailed")),
                  )
                }}
                onPhotoRemove={() => { if (selectedId) photoRemove.mutate({ personId: selectedId }) }}
                onEditContacts={() => setShowContactEditor((v) => !v)}
                onLogContact={handleLogContact}
                onDelete={handleDeletePerson}
                logging={addInteraction.isPending}
              />

              {showContactEditor ? (
                <div className="people-block space-y-3 p-4">
                  <div className="flex items-center justify-between">
                    <div className="people-dossier-section-title">
                      {t("hub.people.contacts")}
                    </div>
                    <button
                      type="button"
                      className="rounded-lg p-1 text-muted-foreground hover:bg-fill-2"
                      onClick={() => setShowContactEditor(false)}
                      aria-label={t("common.close")}
                      title={t("common.close")}
                    >
                      <X className="size-4" />
                    </button>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <Input
                      value={editForm.name}
                      onChange={(e) =>
                        setEditForm((f) => ({ ...f, name: e.target.value }))
                      }
                      placeholder={t("hub.people.name")}
                    />
                    <RelationshipSelect
                      value={editForm.relationship}
                      onChange={(v) => setEditForm((f) => ({ ...f, relationship: v as Relationship }))}
                    />
                    <Input
                      value={editForm.email}
                      onChange={(e) =>
                        setEditForm((f) => ({ ...f, email: e.target.value }))
                      }
                      placeholder={t("hub.people.primaryEmail")}
                      type="email"
                    />
                    <Input
                      value={editForm.phone}
                      onChange={(e) =>
                        setEditForm((f) => ({ ...f, phone: e.target.value }))
                      }
                      placeholder={t("hub.people.primaryPhone")}
                    />
                    <Input
                      value={editForm.tags}
                      onChange={(e) =>
                        setEditForm((f) => ({ ...f, tags: e.target.value }))
                      }
                      placeholder={t("hub.people.tags")}
                    />
                    <div className="space-y-1">
                      <label className="text-meta text-muted-foreground">
                        {t("hub.people.contactOn")}
                      </label>
                      <DateField
                        value={editForm.nextFollowUpAt}
                        onChange={(nextFollowUpAt) =>
                          setEditForm((f) => ({
                            ...f,
                            nextFollowUpAt,
                          }))
                        }
                        size="md"
                        className="w-full"
                        aria-label={t("hub.people.contactWhen")}
                      />
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="text-meta text-muted-foreground">
                      {t("hub.people.priority")}
                    </span>
                    <div className="flex gap-1">
                      {[1, 2, 3].map((n) => (
                        <button
                          key={n}
                          type="button"
                          onClick={() =>
                            setEditForm((f) => ({ ...f, importance: n }))
                          }
                          className={cn(
                            "flex size-7 items-center justify-center rounded-lg text-meta tabular-nums",
                            editForm.importance === n
                              ? "bg-fill-3 text-foreground"
                              : "bg-fill-1 text-ink-secondary hover:bg-fill-2",
                          )}
                        >
                          {n}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="flex justify-end">
                    <Button
                      type="button"
                      size="sm"
                      onClick={handleSaveContacts}
                      disabled={
                        !editForm.name.trim() || updatePerson.isPending
                      }
                    >
                      {updatePerson.isPending ? t("hub.people.saving") : t("common.save")}
                    </Button>
                  </div>
                </div>
              ) : null}

              <PersonProfileSection
                profile={selectedProfile}
                notes={selectedPerson.notes ?? ""}
                saving={updateProfile.isPending}
                onSave={handleSaveProfile}
              />

              <PersonNetworkSection
                personId={selectedId}
                links={links as Parameters<typeof PersonNetworkSection>[0]["links"]}
                people={people}
                creating={linkCreate.isPending}
                onCreate={(input) => {
                  if (!selectedId) return
                  linkCreate.mutate({
                    fromPersonId: selectedId,
                    toPersonId: input.toPersonId,
                    relation: input.relation,
                    note: input.note ?? null,
                  })
                }}
                onDelete={(linkId) => trpcClient.people.linkDelete.mutate({ id: linkId }).then(invalidatePeople)}
                onUpdate={(input) => linkUpdate.mutate(input)}
                onOpenPerson={(id) => {
                  setSelectedId(id)
                  setShowContactEditor(false)
                }}
              />

              <PersonEntityLinksSection personId={selectedId} />

              <PersonMemorySection
                centerNodeId={
                  dossierQuery.data?.memoryNode?.id ??
                  (selectedPerson as { memoryNodeId?: string | null })
                    .memoryNodeId
                }
                nodes={neighborhood?.nodes}
                edges={neighborhood?.edges}
                available={graphAvailable && !dossierQuery.isError}
                personId={selectedId}
                onChanged={invalidatePeople}
              />

              <PersonBoard
                items={boardItems}
                creating={boardCreate.isPending}
                busy={boardUpdate.isPending}
                onCreate={(input) => {
                  if (!selectedId) return
                  boardCreate.mutate({ personId: selectedId, ...input })
                }}
                onUpdate={(id, patch) => {
                  boardUpdate.mutate({ id, ...patch })
                }}
                onDelete={(id) => trpcClient.people.boardDelete.mutate({ id }).then(invalidatePeople)}
              />

              <PersonTimeline
                items={interactions}
                adding={addInteraction.isPending}
                onAdd={(input) => {
                  if (!selectedId) return
                  addInteraction.mutate(
                    { personId: selectedId, ...input },
                    {
                      onSuccess: () => toast.success(t("hub.people.recorded")),
                    },
                  )
                }}
                onDelete={(id) => trpcClient.people.interactionDelete.mutate({ id }).then(invalidatePeople)}
                onUpdate={(input) => updateInteraction.mutate(input)}
              />
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
