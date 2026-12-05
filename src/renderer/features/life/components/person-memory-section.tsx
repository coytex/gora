"use client"

import { useMemo, useState } from "react"
import { toast } from "sonner"
import { Link2, Network, Pencil, Plus, Trash2 } from "../../../icons/gora"
import { Button } from "../../../components/ui/button"
import { IconAction } from "../../../components/ui/icon-action"
import { Input } from "../../../components/ui/input"
import { Textarea } from "../../../components/ui/textarea"
import { cn } from "../../../lib/utils"
import { translate, useT } from "../../../lib/i18n"
import { trpc, trpcClient } from "../../../lib/trpc"
import { EntityContextMenu, EntityMenuButton, useDeferredDelete, type EntityAction } from "../../dashboard/life-actions"
import { KnowledgeGraphCanvas } from "./knowledge-graph-canvas"

export type MemoryNode = {
  id: string
  kind: string
  title: string
  content?: string
  summary?: string | null
  importance?: number
}

export type MemoryEdge = {
  id: string
  fromNodeId: string
  toNodeId: string
  relation: string
}

type PersonMemorySectionProps = {
  centerNodeId?: string | null
  nodes?: MemoryNode[] | null
  edges?: MemoryEdge[] | null
  available?: boolean
  onSelectNode?: (node: MemoryNode) => void
  /** Enables add / edit / unlink / delete of the person's facts. */
  personId?: string | null
  /** Refresh the dossier after a change. */
  onChanged?: () => void
  className?: string
}

const MAX_GRAPH_NODES = 16
const KIND_ORDER = [
  "fact",
  "note",
  "memory",
  "task",
  "project",
  "person",
  "concept",
  "entity",
  "source",
]

function kindLabel(kind: string): string {
  if (KIND_ORDER.includes(kind)) return translate(`life.memory.kind.${kind}`)
  return kind.charAt(0).toUpperCase() + kind.slice(1)
}

function kindRank(kind: string): number {
  const i = KIND_ORDER.indexOf(kind)
  return i === -1 ? 99 : i
}

function snippet(node: MemoryNode): string | null {
  const raw = (node.summary || node.content || "").trim()
  if (!raw) return null
  if (raw === node.title.trim()) return null
  return raw.length > 160 ? `${raw.slice(0, 157)}…` : raw
}

/** Keep center + direct 1-hop neighbors only, capped for a readable graph. */
function focusNeighborhood(
  centerNodeId: string | null | undefined,
  nodes: MemoryNode[],
  edges: MemoryEdge[],
  maxNeighbors = MAX_GRAPH_NODES - 1,
): { nodes: MemoryNode[]; edges: MemoryEdge[] } {
  if (!centerNodeId) return { nodes: [], edges: [] }
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const center = byId.get(centerNodeId)
  if (!center) return { nodes: [], edges: [] }

  const oneHopEdges = edges.filter(
    (e) => e.fromNodeId === centerNodeId || e.toNodeId === centerNodeId,
  )
  const neighborIds = new Set<string>()
  for (const e of oneHopEdges) {
    neighborIds.add(e.fromNodeId === centerNodeId ? e.toNodeId : e.fromNodeId)
  }

  const neighbors = [...neighborIds]
    .map((id) => byId.get(id))
    .filter((n): n is MemoryNode => !!n)
    .sort((a, b) => {
      const imp = (b.importance ?? 0) - (a.importance ?? 0)
      if (imp !== 0) return imp
      return kindRank(a.kind) - kindRank(b.kind) || a.title.localeCompare(b.title)
    })
    .slice(0, maxNeighbors)

  const keep = new Set([centerNodeId, ...neighbors.map((n) => n.id)])
  return {
    nodes: [center, ...neighbors],
    edges: oneHopEdges.filter(
      (e) => keep.has(e.fromNodeId) && keep.has(e.toNodeId),
    ),
  }
}

export function PersonMemorySection({
  centerNodeId,
  nodes,
  edges,
  available = true,
  onSelectNode,
  personId,
  onChanged,
  className,
}: PersonMemorySectionProps) {
  const t = useT()
  const [showGraph, setShowGraph] = useState(false)
  const { hiddenIds: hiddenNodes, remove: removeNode } = useDeferredDelete("memory-nodes")
  const { hiddenIds: hiddenEdges, remove: removeEdge } = useDeferredDelete("memory-edges")
  const safeNodes = (nodes ?? []).filter((n) => !hiddenNodes.has(n.id))
  const safeEdges = (edges ?? []).filter((e) => !hiddenEdges.has(e.id))
  const manageable = Boolean(personId)
  const [adding, setAdding] = useState(false)
  const [editing, setEditing] = useState<{ id: string; title: string; content: string } | null>(null)
  const [title, setTitle] = useState("")
  const [body, setBody] = useState("")
  const fail = (e: { message: string }) => toast.error(e.message)
  const createFact = trpc.people.createFact.useMutation({
    onSuccess: () => { onChanged?.(); setAdding(false); setTitle(""); setBody(""); toast.success(t("life.memory.factAdded")) },
    onError: fail,
  })
  const upsert = trpc.memory.upsert.useMutation({ onSuccess: () => { onChanged?.(); setEditing(null) }, onError: fail })

  const actionsFor = (n: MemoryNode): EntityAction[] => {
    const edge = safeEdges.find((e) => (e.fromNodeId === centerNodeId && e.toNodeId === n.id) || (e.toNodeId === centerNodeId && e.fromNodeId === n.id))
    return [
      { id: "edit", label: t("common.edit"), icon: <Pencil className="size-4" />, hidden: n.kind === "person", onSelect: () => setEditing({ id: n.id, title: n.title, content: n.content ?? n.summary ?? "" }) },
      {
        id: "unlink", label: t("life.memory.unlink"), icon: <Link2 className="size-4" />, hidden: !edge, separator: true,
        onSelect: () => edge && void removeEdge({ id: edge.id, label: t("life.memory.linkWith", { title: n.title }), run: () => trpcClient.memory.deleteEdge.mutate({ id: edge.id }), onDone: onChanged }),
      },
      {
        id: "delete", label: t("life.memory.deleteFromMemory"), icon: <Trash2 className="size-4" />, destructive: true, hidden: n.kind === "person",
        onSelect: () => void removeNode({ id: n.id, label: `«${n.title}»`, description: t("life.memory.deleteDescription"), run: () => trpcClient.memory.delete.mutate({ id: n.id }), onDone: onChanged }),
      },
    ]
  }

  const linked = useMemo(() => {
    return safeNodes
      .filter((n) => n.id !== centerNodeId)
      .sort((a, b) => {
        const imp = (b.importance ?? 0) - (a.importance ?? 0)
        if (imp !== 0) return imp
        return kindRank(a.kind) - kindRank(b.kind) || a.title.localeCompare(b.title)
      })
  }, [safeNodes, centerNodeId])

  const graph = useMemo(
    () => focusNeighborhood(centerNodeId, safeNodes, safeEdges),
    [centerNodeId, safeNodes, safeEdges],
  )

  const groups = useMemo(() => {
    const map = new Map<string, MemoryNode[]>()
    for (const n of linked) {
      const key = n.kind || "other"
      const list = map.get(key) ?? []
      list.push(n)
      map.set(key, list)
    }
    return [...map.entries()].sort(
      (a, b) => kindRank(a[0]) - kindRank(b[0]),
    )
  }, [linked])

  if (!available) return null
  return (
    <section className={cn("space-y-4", className)}>
      <div className="flex items-end justify-between gap-3">
        <div>
          <div className="people-dossier-section-title">
            {t("life.memory.title")}
            {linked.length > 0 ? (
              <span className="ml-2 text-meta font-normal tabular-nums text-muted-foreground">
                {linked.length}
              </span>
            ) : null}
          </div>
        </div>
        <div className="flex items-center gap-1">
        {manageable && available && !adding ? (
          <IconAction label={t("life.memory.addFact")} className="size-8" onClick={() => setAdding(true)}>
            <Plus />
          </IconAction>
        ) : null}
        {available && graph.nodes.length > 1 ? (
          <IconAction
            label={t("life.memory.graph")}
            className="size-8"
            pressed={showGraph}
            aria-expanded={showGraph}
            onClick={() => setShowGraph((v) => !v)}
          >
            <Network />
          </IconAction>
        ) : null}
        </div>
      </div>

      {adding && personId ? (
        <form
          className="people-block space-y-2 p-3"
          onSubmit={(e) => { e.preventDefault(); if (title.trim()) createFact.mutate({ personId, title: title.trim(), body: body.trim() || undefined }) }}
        >
          <Input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t("life.memory.factPlaceholder")} />
          <Textarea value={body} onChange={(e) => setBody(e.target.value)} placeholder={t("life.memory.detailsPlaceholder")} className="min-h-[56px]" />
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setAdding(false)}>{t("common.cancel")}</Button>
            <Button type="submit" size="sm" disabled={!title.trim() || createFact.isPending}>{t("common.add")}</Button>
          </div>
        </form>
      ) : null}

      {linked.length === 0 ? null : (
        <div className="people-memory-list">
          {groups.map(([kind, items]) => (
            <div key={kind} className="people-memory-group">
              <div className="people-memory-group-label">
                {kindLabel(kind)}
                <span className="tabular-nums text-muted-foreground">{items.length}</span>
              </div>
              <ul className="people-memory-items">
                {items.map((n) => {
                  const body = snippet(n)
                  if (editing?.id === n.id) {
                    return (
                      <li key={n.id} className="people-block space-y-2 p-3">
                        <Input autoFocus value={editing.title} onChange={(e) => setEditing({ ...editing, title: e.target.value })} />
                        <Textarea value={editing.content} onChange={(e) => setEditing({ ...editing, content: e.target.value })} className="min-h-[56px]" />
                        <div className="flex justify-end gap-2">
                          <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(null)}>{t("common.cancel")}</Button>
                          <Button type="button" size="sm" disabled={!editing.title.trim() || upsert.isPending}
                            onClick={() => upsert.mutate({ id: editing.id, title: editing.title.trim(), content: editing.content })}>{t("common.save")}</Button>
                        </div>
                      </li>
                    )
                  }
                  const actions = manageable ? actionsFor(n) : []
                  return (
                    <EntityContextMenu key={n.id} actions={actions}>
                    <li className="group flex items-center gap-1">
                      <button
                        type="button"
                        className="people-memory-row min-w-0 flex-1"
                        onClick={() => onSelectNode?.(n)}
                      >
                        <span className="people-memory-kind">
                          {kindLabel(n.kind)}
                        </span>
                        <span className="people-memory-body">
                          <span className="people-memory-title">{n.title}</span>
                          {body ? (
                            <span className="people-memory-snippet">{body}</span>
                          ) : null}
                        </span>
                      </button>
                      <EntityMenuButton actions={actions} className="opacity-0 group-hover:opacity-100" />
                    </li>
                    </EntityContextMenu>
                  )
                })}
              </ul>
            </div>
          ))}
        </div>
      )}

      {showGraph && available && graph.nodes.length > 1 ? (
        <div className="people-memory-graph">
          <div className="people-memory-graph-meta">
            <span>{t("life.memory.nearest")}</span>
            <span className="tabular-nums">
              {t("life.memory.shown", { shown: Math.max(0, graph.nodes.length - 1), total: linked.length })}
            </span>
          </div>
          <div className="people-memory-graph-canvas">
            <KnowledgeGraphCanvas
              nodes={graph.nodes}
              edges={graph.edges}
              focusId={centerNodeId}
              selectedId={centerNodeId}
              onSelect={(id) => {
                const n = graph.nodes.find((x) => x.id === id)
                if (n) onSelectNode?.(n)
              }}
              emptyLabel={t("life.memory.noDirect")}
              className="h-full"
              palette="muted"
            />
          </div>
        </div>
      ) : null}
    </section>
  )
}
