"use client"

import { useMemo, useState } from "react"
import { useSetAtom } from "jotai"
import { toast } from "sonner"
import { ArrowRight, Brain, ExternalLink, Eye, Link2, ListFilter, Pencil, Plus, Search, Trash2 } from "../../icons/gora"
import { trpc, trpcClient } from "../../lib/trpc"
import { useT } from "../../lib/i18n"
import type { Translate } from "../../../shared/i18n"
import { Button } from "../../components/ui/button"
import { IconAction } from "../../components/ui/icon-action"
import { Input } from "../../components/ui/input"
import { Textarea } from "../../components/ui/textarea"
import { Popover, PopoverContent, PopoverTrigger } from "../../components/ui/popover"
import { Switch } from "../../components/ui/switch"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select"
import { SearchableSelect } from "../../components/ui/search-combobox"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "../../components/ui/dialog"
import { cn } from "../../lib/utils"
import { selectedPersonIdAtom } from "../agents/atoms"
import { useGuardedSetSection } from "../modules/modules-state"
import { DashboardHeader, DashHeaderNewButton } from "./dashboard-header"
import { KnowledgeGraphCanvas } from "../life/components/knowledge-graph-canvas"
import { EntityContextMenu, EntityMenuButton, useDeferredDelete, type EntityAction } from "./life-actions"

const KNOWN_KINDS = ["all", "person", "fact", "project", "memory", "note", "concept", "task", "entity", "source"]
const kindLabel = (t: Translate, k: string) => (KNOWN_KINDS.includes(k) ? t(`hub.memory.kindPlural.${k}`) : k)
const kindOne = (t: Translate, k: string) => (k !== "all" && KNOWN_KINDS.includes(k) ? t(`hub.memory.kindOne.${k}`) : k)
const EDITABLE_KINDS = ["fact", "memory", "concept", "project", "task", "entity", "note"] as const
const RELATIONS: Array<{ value: string; key: string }> = [
  { value: "related", key: "related" },
  { value: "part_of", key: "partOf" },
  { value: "depends_on", key: "dependsOn" },
  { value: "supports", key: "supports" },
  { value: "contradicts", key: "contradicts" },
  { value: "mentions", key: "mentions" },
  { value: "derived_from", key: "derivedFrom" },
  { value: "same_as", key: "sameAs" },
  { value: "parent_of", key: "parentOf" },
  { value: "child_of", key: "childOf" },
]
const relationLabel = (t: Translate, r: string) => {
  const rel = RELATIONS.find((x) => x.value === r)
  return rel ? t(`hub.memory.relations.${rel.key}`) : r.replace(/_/g, " ")
}

const KINDS = [
  "all",
  "person",
  "fact",
  "project",
  "memory",
  "note",
  "concept",
  "task",
  "entity",
  "source",
] as const

type GraphNode = {
  id: string
  kind: string
  title: string
  content?: string | null
  summary?: string | null
  importance: number
  tags?: string[] | unknown
  meta?: Record<string, unknown>
}

function parseTags(tags: unknown): string[] {
  if (Array.isArray(tags)) return tags.filter((t): t is string => typeof t === "string")
  if (typeof tags === "string") {
    try {
      const parsed = JSON.parse(tags)
      return Array.isArray(parsed)
        ? parsed.filter((t): t is string => typeof t === "string")
        : []
    } catch {
      return []
    }
  }
  return []
}

function hasAutoTag(tags: string[]): boolean {
  return tags.some(
    (t) => t === "auto" || t.startsWith("auto-") || t.startsWith("auto_"),
  )
}

function personIdFromNode(node: GraphNode): string | null {
  const meta = node.meta
  if (meta && typeof meta.personId === "string" && meta.personId) {
    return meta.personId
  }
  return null
}

type NodeDraft = { id?: string; title: string; kind: string; content: string; tags: string; importance: string }

function NodeDialog({ draft, onClose, onSaved }: { draft: NodeDraft; onClose: () => void; onSaved: (id: string) => void }) {
  const t = useT()
  const utils = trpc.useUtils()
  const [form, setForm] = useState(draft)
  const upsert = trpc.memory.upsert.useMutation({
    onSuccess: (node) => { void utils.memory.invalidate(); toast.success(form.id ? t("hub.memory.saved") : t("hub.memory.nodeAdded")); if (node?.id) onSaved(node.id); onClose() },
    onError: (e) => toast.error(e.message),
  })
  const kinds = EDITABLE_KINDS.includes(form.kind as never) ? EDITABLE_KINDS : [form.kind, ...EDITABLE_KINDS]
  const submit = () => {
    if (!form.title.trim() || upsert.isPending) return
    upsert.mutate({
      ...(form.id ? { id: form.id } : {}),
      title: form.title.trim(),
      kind: form.kind,
      content: form.content,
      tags: form.tags.split(",").map((x) => x.trim()).filter(Boolean),
      importance: Number(form.importance),
    })
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="memory-scope max-w-lg">
        <DialogHeader><DialogTitle>{form.id ? t("hub.memory.editNode") : t("hub.memory.newNode")}</DialogTitle></DialogHeader>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); submit() }}>
          <Input autoFocus value={form.title} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} placeholder={t("hub.memory.name")} />
          <div className="grid grid-cols-2 gap-3">
            <Select value={form.kind} onValueChange={(kind) => setForm((f) => ({ ...f, kind }))}>
              <SelectTrigger aria-label={t("hub.memory.type")}><SelectValue /></SelectTrigger>
              <SelectContent>{kinds.map((k) => <SelectItem key={k} value={k}>{kindOne(t, k)}</SelectItem>)}</SelectContent>
            </Select>
            <Select value={form.importance} onValueChange={(importance) => setForm((f) => ({ ...f, importance }))}>
              <SelectTrigger aria-label={t("hub.memory.importance")}><SelectValue /></SelectTrigger>
              <SelectContent>{[0, 1, 2, 3, 4, 5].map((n) => <SelectItem key={n} value={String(n)}>{t("hub.memory.importanceN", { n })}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <Textarea value={form.content} onChange={(e) => setForm((f) => ({ ...f, content: e.target.value }))} rows={5} placeholder={t("hub.memory.content")} />
          <Input value={form.tags} onChange={(e) => setForm((f) => ({ ...f, tags: e.target.value }))} placeholder={t("hub.memory.tags")} />
          <DialogFooter>
            <Button type="button" size="sm" variant="ghost" onClick={onClose}>{t("common.cancel")}</Button>
            <Button type="submit" size="sm" disabled={!form.title.trim() || upsert.isPending}>{upsert.isPending ? t("hub.memory.saving") : form.id ? t("common.save") : t("common.add")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/**
 * Memory = visual knowledge graph first, inspector second.
 */
export function MemoryView() {
  const t = useT()
  const setSection = useGuardedSetSection()
  const setSelectedPersonId = useSetAtom(selectedPersonIdAtom)

  const [query, setQuery] = useState("")
  const [kind, setKind] = useState<(typeof KINDS)[number]>("all")
  const [selectedId, setSelectedId] = useState<string | null>(null)
  /** Density: hide nodes below this importance (default 3 — graphs stay readable). */
  const [minImportance, setMinImportance] = useState(3)
  const [hideSource, setHideSource] = useState(true)
  const [hideNotes, setHideNotes] = useState(true)
  const [hideAuto, setHideAuto] = useState(true)
  const [focusNeighborhood, setFocusNeighborhood] = useState(false)
  const [nodeDraft, setNodeDraft] = useState<NodeDraft | null>(null)
  const [linking, setLinking] = useState(false)
  const [linkTarget, setLinkTarget] = useState<string | null>(null)
  const [linkRelation, setLinkRelation] = useState("related")
  const utils = trpc.useUtils()
  const { hiddenIds: hiddenNodes, remove: removeNode } = useDeferredDelete("memory-nodes")
  const { hiddenIds: hiddenEdges, remove: removeEdge } = useDeferredDelete("memory-edges")
  const refreshMemory = () => { void utils.memory.invalidate() }
  const link = trpc.memory.link.useMutation({
    onSuccess: () => { refreshMemory(); setLinking(false); setLinkTarget(null); toast.success(t("hub.memory.linkAdded")) },
    onError: (e) => toast.error(e.message),
  })

  const graphQuery = trpc.memory.graph.useQuery({
    limit: 250,
    kind: kind === "all" ? undefined : kind,
  })
  // Fallback if older main build lacks memory.graph
  const listFallback = trpc.memory.list.useQuery(
    { limit: 250, kind: kind === "all" ? undefined : kind },
    { enabled: graphQuery.isError || graphQuery.data == null },
  )
  const searchQuery = trpc.memory.search.useQuery(
    { query, limit: 40 },
    { enabled: query.trim().length >= 2 },
  )
  const neighborhood = trpc.memory.neighborhood.useQuery(
    { nodeId: selectedId ?? "", depth: 1, limit: 80 },
    { enabled: !!selectedId },
  )
  const peopleQuery = trpc.people.list.useQuery()

  const graphNodes = ((graphQuery.data?.nodes ?? listFallback.data ?? []) as GraphNode[]).filter((n) => !hiddenNodes.has(n.id))
  const graphEdges = (graphQuery.data?.edges ?? []).filter((e) => !hiddenEdges.has(e.id) && !hiddenNodes.has(e.fromNodeId) && !hiddenNodes.has(e.toNodeId))

  const personByMemoryNode = useMemo(() => {
    const m = new Map<string, string>()
    for (const p of peopleQuery.data ?? []) {
      const mid = (p as { memoryNodeId?: string | null }).memoryNodeId
      if (mid) m.set(mid, p.id)
    }
    return m
  }, [peopleQuery.data])

  const resolvePersonId = (node: GraphNode): string | null =>
    personIdFromNode(node) ?? personByMemoryNode.get(node.id) ?? null

  const openPersonDossier = (node: GraphNode) => {
    const personId = resolvePersonId(node)
    if (!personId) return
    if (!setSection("people")) return
    setSelectedPersonId(personId)
  }

  const baseNodes: GraphNode[] =
    focusNeighborhood && selectedId && neighborhood.data?.nodes
      ? (neighborhood.data.nodes as GraphNode[]).filter((n) => !hiddenNodes.has(n.id))
      : graphNodes

  const baseEdges =
    focusNeighborhood && selectedId && neighborhood.data?.edges
      ? neighborhood.data.edges.filter((e) => !hiddenEdges.has(e.id))
      : graphEdges

  const visibleNodes = useMemo(() => {
    const filtered = baseNodes.filter((n) => {
      if ((n.importance ?? 0) < minImportance) return false
      if (hideSource && n.kind === "source" && kind !== "source") return false
      if (hideNotes && n.kind === "note" && kind !== "note") return false
      if (hideAuto && hasAutoTag(parseTags(n.tags))) return false
      return true
    })
    // Soft cap: keep highest-importance nodes so the canvas stays navigable
    const CAP = 120
    if (filtered.length <= CAP || focusNeighborhood) return filtered
    const ranked = [...filtered].sort(
      (a, b) =>
        (b.importance ?? 0) - (a.importance ?? 0) ||
        a.title.localeCompare(b.title),
    )
    const keep = new Set(ranked.slice(0, CAP).map((n) => n.id))
    if (selectedId) keep.add(selectedId)
    return filtered.filter((n) => keep.has(n.id))
  }, [
    baseNodes,
    minImportance,
    hideSource,
    hideNotes,
    hideAuto,
    kind,
    focusNeighborhood,
    selectedId,
  ])

  const visibleIds = useMemo(
    () => new Set(visibleNodes.map((n) => n.id)),
    [visibleNodes],
  )

  const visibleEdges = useMemo(
    () =>
      baseEdges.filter(
        (e) => visibleIds.has(e.fromNodeId) && visibleIds.has(e.toNodeId),
      ),
    [baseEdges, visibleIds],
  )

  const selected =
    selectedId && hiddenNodes.has(selectedId)
      ? null
      : visibleNodes.find((n) => n.id === selectedId) ??
        graphNodes.find((n) => n.id === selectedId) ??
        (neighborhood.data?.node as GraphNode | null | undefined) ??
        null

  const draftFrom = (node: GraphNode): NodeDraft => ({
    id: node.id,
    title: node.title,
    kind: node.kind,
    content: node.content ?? node.summary ?? "",
    tags: parseTags(node.tags).join(", "),
    importance: String(node.importance ?? 0),
  })

  const nodeActions = (node: GraphNode): EntityAction[] => [
    { id: "open", label: t("hub.memory.showInInspector"), icon: <Eye className="size-4" />, hidden: node.id === selectedId, onSelect: () => setSelectedId(node.id) },
    { id: "dossier", label: t("hub.memory.openDossier"), icon: <ExternalLink className="size-4" />, hidden: !(node.kind === "person" && resolvePersonId(node)), onSelect: () => openPersonDossier(node) },
    { id: "edit", label: t("hub.memory.edit"), icon: <Pencil className="size-4" />, hidden: node.kind === "person", onSelect: () => setNodeDraft(draftFrom(node)) },
    { id: "link", label: t("hub.memory.linkTo"), icon: <Link2 className="size-4" />, onSelect: () => { setSelectedId(node.id); setLinking(true) } },
    {
      id: "delete", label: t("hub.memory.deleteNode"), icon: <Trash2 className="size-4" />, destructive: true, separator: true, hidden: node.kind === "person",
      onSelect: () => {
        if (selectedId === node.id) setSelectedId(null)
        void removeNode({ id: node.id, label: t("hub.memory.nodeLabel", { title: node.title }), description: t("hub.memory.withLinks"), run: () => trpcClient.memory.delete.mutate({ id: node.id }), onDone: refreshMemory })
      },
    },
  ]

  const linkOptions = useMemo(
    () => graphNodes.filter((n) => n.id !== selectedId).map((n) => ({ value: n.id, label: n.title, description: kindOne(t, n.kind) })),
    [graphNodes, selectedId, t],
  )

  const searchHits = searchQuery.data ?? []

  const kindCounts = useMemo(() => {
    const m = new Map<string, number>()
    for (const n of graphNodes) {
      m.set(n.kind, (m.get(n.kind) ?? 0) + 1)
    }
    return m
  }, [graphNodes])

  const filtersActive = minImportance !== 3 || !hideSource || !hideNotes || !hideAuto || focusNeighborhood
  const graphLoading = graphNodes.length === 0 && (graphQuery.isLoading || listFallback.isLoading)

  return (
    <div className="memory-scope flex h-full min-h-0 flex-col">
      <DashboardHeader
        title={t("hub.memory.title")}
        actions={<DashHeaderNewButton onClick={() => setNodeDraft({ title: "", kind: "fact", content: "", tags: "", importance: "3" })} />}
      />

      <div className="flex min-h-0 flex-1">
        {/* Constellation */}
        <div className="relative min-w-0 flex-1">
          <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex flex-col gap-2 px-4 pt-3">
            <div className="flex items-start justify-between gap-3">
              <div className="pointer-events-auto -ml-1 flex max-w-full flex-wrap items-center gap-0.5" role="group">
                {KINDS.map((k) => {
                  const count =
                    k === "all" ? graphNodes.length : (kindCounts.get(k) ?? 0)
                  if (k !== "all" && count === 0) return null
                  return (
                    <button
                      key={k}
                      type="button"
                      aria-pressed={kind === k}
                      onClick={() => setKind(k)}
                      className={cn("memory-chip", kind === k && "is-active")}
                    >
                      {kindLabel(t, k)}
                      <span className="memory-chip-count">{count}</span>
                    </button>
                  )
                })}
                <Popover>
                  <PopoverTrigger asChild>
                    <button type="button" className={cn("memory-chip", filtersActive && "is-active")} aria-label={t("hub.memory.filter")}>
                      <ListFilter className="size-4" aria-hidden="true" />
                      {t("hub.memory.filter")}
                      {filtersActive ? <span aria-hidden="true" className="inline-block size-1.5 rounded-full bg-foreground/60" /> : null}
                    </button>
                  </PopoverTrigger>
                  <PopoverContent align="start" className="memory-scope w-72 space-y-3 rounded-2xl border-0 p-3 shadow-none">
                    <label className="flex items-center justify-between gap-3 text-caption text-ink-secondary">
                      <span>{t("hub.memory.importanceAtLeast")}</span>
                      <Select value={String(minImportance)} onValueChange={(v) => setMinImportance(Number(v))}>
                        <SelectTrigger className="memory-pill h-7 w-auto gap-1 px-3 text-meta" aria-label={t("hub.memory.minImportance")}><SelectValue /></SelectTrigger>
                        <SelectContent>{[0, 1, 2, 3, 4, 5].map((n) => <SelectItem key={n} value={String(n)}>{n}</SelectItem>)}</SelectContent>
                      </Select>
                    </label>
                    {([
                      [t("hub.memory.sources"), !hideSource, () => setHideSource((v) => !v)],
                      [t("hub.memory.notes"), !hideNotes, () => setHideNotes((v) => !v)],
                      [t("hub.memory.auto"), !hideAuto, () => setHideAuto((v) => !v)],
                    ] as const).map(([label, on, toggle]) => (
                      <label key={label} className="flex items-center justify-between gap-3 text-caption text-ink-secondary">
                        <span>{label}</span>
                        <Switch checked={on} onCheckedChange={toggle} aria-label={label} />
                      </label>
                    ))}
                    <label className={cn("flex items-center justify-between gap-3 text-caption text-ink-secondary", !selectedId && "opacity-40")}>
                      <span>{t("hub.memory.neighborhood")}</span>
                      <Switch checked={focusNeighborhood && !!selectedId} disabled={!selectedId} onCheckedChange={setFocusNeighborhood} aria-label={t("hub.memory.neighborhood")} />
                    </label>
                  </PopoverContent>
                </Popover>
              </div>
              <div className="pointer-events-auto relative w-[220px] shrink-0">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t("hub.memory.findNode")}
                  className="h-8 rounded-xl border-0 bg-fill-1 py-0 pl-8 pr-2 text-caption shadow-none"
                />
                {query.trim().length >= 2 && searchHits.length > 0 ? (
                  <ul className="absolute right-0 top-full z-20 mt-1.5 max-h-60 w-full overflow-y-auto rounded-2xl bg-raised p-1.5">
                    {searchHits.map((n) => (
                      <EntityContextMenu key={n.id} actions={nodeActions(n as GraphNode)}>
                      <li>
                        <button
                          type="button"
                          className="flex min-h-9 w-full flex-col justify-center rounded-xl px-2.5 py-1 text-left transition-colors hover:bg-fill-1"
                          onClick={() => {
                            setSelectedId(n.id)
                            setQuery("")
                          }}
                        >
                          <span className="truncate text-caption font-medium">
                            {n.title}
                          </span>
                          <span className="text-meta text-muted-foreground">
                            {kindOne(t, n.kind)}
                          </span>
                        </button>
                      </li>
                      </EntityContextMenu>
                    ))}
                  </ul>
                ) : null}
              </div>
            </div>
          </div>

          <KnowledgeGraphCanvas
            nodes={visibleNodes}
            edges={visibleEdges}
            selectedId={selectedId}
            focusId={focusNeighborhood ? selectedId : null}
            onSelect={setSelectedId}
            onActivate={(id) => {
              const node =
                visibleNodes.find((n) => n.id === id) ??
                graphNodes.find((n) => n.id === id)
              if (node?.kind === "person" && resolvePersonId(node)) {
                openPersonDossier(node)
              }
            }}
            emptyLabel={
              graphLoading
                ? t("common.loading")
                : graphNodes.length === 0
                  ? t("hub.memory.emptyGraph")
                  : t("hub.memory.emptyFiltered")
            }
            emptyState={
              <div className="flex flex-col items-center gap-1.5 px-6 text-center">
                <Brain className="mb-1 size-5 text-muted-foreground" />
                {graphLoading ? (
                  <p className="text-caption text-muted-foreground">{t("common.loading")}</p>
                ) : (
                  <>
                    <p className="text-caption font-medium text-foreground">
                      {graphNodes.length === 0 ? t("hub.memory.emptyGraphTitle") : t("hub.memory.emptyFilteredTitle")}
                    </p>
                    <p className="max-w-xs text-meta leading-relaxed text-muted-foreground">
                      {graphNodes.length === 0 ? t("hub.memory.emptyGraph") : t("hub.memory.emptyFiltered")}
                    </p>
                  </>
                )}
              </div>
            }
            className="h-full"
          />
        </div>

        {/* Inspector */}
        {selected ? <aside className="memory-aside">
            <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin scrollbar-thumb-muted-foreground/20 scrollbar-track-transparent px-4 py-4">
              <div className="flex items-start justify-between gap-2">
                <p className="text-meta text-muted-foreground">
                  {kindOne(t, selected.kind)}
                  {selected.importance > 0
                    ? t("hub.memory.importanceSuffix", { n: selected.importance })
                    : ""}
                </p>
                <EntityMenuButton actions={nodeActions(selected)} className="-mr-2 -mt-1" />
              </div>
              <EntityContextMenu actions={nodeActions(selected)}>
                <h2 className="mt-1 text-[15px] font-semibold leading-5">
                  {selected.title}
                </h2>
              </EntityContextMenu>
              {selected.kind === "person" && resolvePersonId(selected) ? (
                <button
                  type="button"
                  onClick={() => openPersonDossier(selected)}
                  className="mt-3 inline-flex h-7 items-center gap-1 rounded-full bg-fill-2 px-3 text-caption font-medium text-foreground transition-colors hover:bg-fill-3"
                >
                  {t("hub.memory.openDossier")}
                  <ArrowRight className="size-4 text-muted-foreground" />
                </button>
              ) : null}
              {(selected.summary || selected.content) && (
                <p className="mt-4 whitespace-pre-wrap text-[13px] leading-[18px] text-foreground">
                  {selected.summary || selected.content}
                </p>
              )}
              {parseTags(selected.tags).length > 0 && (
                <div className="mt-4 flex flex-wrap gap-1.5">
                  {parseTags(selected.tags).map((tag) => (
                    <span
                      key={tag}
                      className="inline-flex h-6 items-center rounded-full bg-fill-2 px-2.5 text-meta text-ink-secondary"
                    >
                      {tag}
                    </span>
                  ))}
                </div>
              )}

              <div className="mt-7">
                <div className="flex items-center justify-between">
                  <p className="text-caption text-muted-foreground">
                    {t("hub.memory.links")}
                  </p>
                  {!linking && (
                    <IconAction label={t("hub.memory.link")} size="sm" onClick={() => setLinking(true)}>
                      <Plus />
                    </IconAction>
                  )}
                </div>
                {linking && (
                  <div className="mt-2 space-y-2 rounded-[14px] bg-fill-1 p-2.5">
                    <SearchableSelect value={linkTarget} onChange={setLinkTarget} options={linkOptions} placeholder={t("hub.memory.linkWhich")} searchPlaceholder={t("hub.memory.findNode")} size="sm" />
                    <Select value={linkRelation} onValueChange={setLinkRelation}>
                      <SelectTrigger className="h-8 text-meta" aria-label={t("hub.memory.relationType")}><SelectValue /></SelectTrigger>
                      <SelectContent>{RELATIONS.map((r) => <SelectItem key={r.value} value={r.value}>{t(`hub.memory.relations.${r.key}`)}</SelectItem>)}</SelectContent>
                    </Select>
                    <div className="flex justify-end gap-2">
                      <Button type="button" size="sm" variant="ghost" onClick={() => { setLinking(false); setLinkTarget(null) }}>{t("common.cancel")}</Button>
                      <Button type="button" size="sm" disabled={!linkTarget || link.isPending} onClick={() => linkTarget && link.mutate({ fromNodeId: selected.id, toNodeId: linkTarget, relation: linkRelation })}>{t("hub.memory.link")}</Button>
                    </div>
                  </div>
                )}
                {(neighborhood.data?.edges?.filter((e) => !hiddenEdges.has(e.id)).length ?? 0) === 0 ? (
                  <p className="mt-2 px-1 text-caption text-muted-foreground">
                    {t("hub.memory.noLinks")}
                  </p>
                ) : (
                  <ul className="mt-2 space-y-0.5">
                    {neighborhood.data!.edges.filter((e) => !hiddenEdges.has(e.id)).map((e) => {
                      const otherId =
                        e.fromNodeId === selected.id
                          ? e.toNodeId
                          : e.fromNodeId
                      const other = neighborhood.data!.nodes.find(
                        (n) => n.id === otherId,
                      )
                      const edgeActions: EntityAction[] = [
                        { id: "open", label: t("hub.memory.goToNode"), icon: <Eye className="size-4" />, onSelect: () => setSelectedId(otherId) },
                        {
                          id: "delete", label: t("hub.memory.deleteLink"), icon: <Trash2 className="size-4" />, destructive: true, separator: true,
                          onSelect: () => void removeEdge({ id: e.id, label: t("hub.memory.linkLabel", { title: other?.title ?? t("hub.memory.nodeFallback") }), run: () => trpcClient.memory.deleteEdge.mutate({ id: e.id }), onDone: refreshMemory }),
                        },
                      ]
                      return (
                        <EntityContextMenu key={e.id} actions={edgeActions}>
                        <li className="group flex items-center gap-1 rounded-xl hover:bg-fill-1">
                          <button
                            type="button"
                            onClick={() => setSelectedId(otherId)}
                            className="flex min-h-9 min-w-0 flex-1 items-baseline gap-2 rounded-xl px-2.5 py-2 text-left"
                          >
                            <span className="shrink-0 text-meta text-muted-foreground">
                              {relationLabel(t, e.relation)}
                            </span>
                            <span className="min-w-0 truncate text-caption font-medium">
                              {other?.title ?? "…"}
                            </span>
                          </button>
                          <EntityMenuButton actions={edgeActions} className="opacity-0 group-hover:opacity-100" />
                        </li>
                        </EntityContextMenu>
                      )
                    })}
                  </ul>
                )}
              </div>
            </div>
        </aside> : null}
      </div>
      {nodeDraft && <NodeDialog key={nodeDraft.id ?? "new"} draft={nodeDraft} onClose={() => setNodeDraft(null)} onSaved={(id) => setSelectedId(id)} />}
    </div>
  )
}
