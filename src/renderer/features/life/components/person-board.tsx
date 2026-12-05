"use client"

import { useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react"
import {
  CheckSquare,
  Copy,
  GripVertical,
  Info,
  Link2,
  Pencil,
  Pin,
  Plus,
  StickyNote,
  Trash2,
} from "../../../icons/gora"
import { Button } from "../../../components/ui/button"
import { IconAction } from "../../../components/ui/icon-action"
import { Input } from "../../../components/ui/input"
import { Textarea } from "../../../components/ui/textarea"
import { EntityContextMenu, EntityMenuButton, useDeferredDelete, type EntityAction } from "../../dashboard/life-actions"
import { cn } from "../../../lib/utils"
import { useT } from "../../../lib/i18n"
import { boardTypeLabel, type BoardCardType } from "./person-utils"

export type PersonBoardCard = {
  id: string
  type: string
  title: string
  body: string
  pinned: number | boolean
  color?: string | null
  memoryNodeId?: string | null
  posX?: number
  posY?: number
  sortOrder?: number
}

type PersonBoardProps = {
  items: PersonBoardCard[]
  onCreate: (input: {
    type: BoardCardType
    title: string
    body: string
    pinned?: boolean
  }) => void
  onUpdate: (
    id: string,
    patch: Partial<{
      title: string
      body: string
      type: string
      pinned: boolean
      posX: number
      posY: number
    }>,
  ) => void
  onDelete: (id: string) => void
  creating?: boolean
  busy?: boolean
}

const CARD_TYPES: { id: BoardCardType; icon: typeof StickyNote }[] =
  [
    { id: "note", icon: StickyNote },
    { id: "fact", icon: Info },
    { id: "task", icon: CheckSquare },
    { id: "link", icon: Link2 },
  ]

const CARD_W = 268
const CARD_GAP_X = 18
const CARD_GAP_Y = 18
const COLS = 3
const CARD_H = 148

function isPinned(value: number | boolean | undefined): boolean {
  return value === true || value === 1
}

function defaultPos(index: number): { x: number; y: number } {
  const col = index % COLS
  const row = Math.floor(index / COLS)
  return {
    x: 16 + col * (CARD_W + CARD_GAP_X),
    y: 16 + row * (CARD_H + CARD_GAP_Y),
  }
}

export function PersonBoard({
  items,
  onCreate,
  onUpdate,
  onDelete,
  creating,
  busy,
}: PersonBoardProps) {
  const t = useT()
  const [showAdd, setShowAdd] = useState(false)
  const [type, setType] = useState<BoardCardType>("note")
  const [title, setTitle] = useState("")
  const [body, setBody] = useState("")
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editTitle, setEditTitle] = useState("")
  const [editBody, setEditBody] = useState("")
  const boardRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{
    id: string
    startX: number
    startY: number
    origX: number
    origY: number
  } | null>(null)
  const [dragPreview, setDragPreview] = useState<{
    id: string
    x: number
    y: number
  } | null>(null)
  const { hiddenIds, remove } = useDeferredDelete("person-board")

  const visibleItems = items.filter((i) => !hiddenIds.has(i.id))
  const pinned = visibleItems.filter((i) => isPinned(i.pinned))
  const rest = visibleItems.filter((i) => !isPinned(i.pinned))
  const ordered = [...pinned, ...rest]

  const positions = useMemo(() => {
    const map = new Map<string, { x: number; y: number }>()
    ordered.forEach((item, i) => {
      const hasPos =
        (item.posX != null && item.posX !== 0) ||
        (item.posY != null && item.posY !== 0)
      map.set(
        item.id,
        hasPos
          ? { x: item.posX ?? 0, y: item.posY ?? 0 }
          : defaultPos(i),
      )
    })
    return map
  }, [ordered])

  const boardHeight = useMemo(() => {
    let maxY = 360
    for (const pos of positions.values()) {
      maxY = Math.max(maxY, pos.y + CARD_H + 24)
    }
    if (dragPreview) maxY = Math.max(maxY, dragPreview.y + CARD_H + 24)
    return maxY
  }, [positions, dragPreview])

  function resetAdd() {
    setShowAdd(false)
    setTitle("")
    setBody("")
    setType("note")
  }

  function handleCreate() {
    const head = title.trim() || body.trim()
    if (!head || creating) return
    onCreate({
      type,
      title: title.trim() || boardTypeLabel(type),
      body: body.trim(),
    })
    resetAdd()
  }

  function startEdit(item: PersonBoardCard) {
    setEditingId(item.id)
    setEditTitle(item.title)
    setEditBody(item.body)
  }

  function actionsFor(item: PersonBoardCard): EntityAction[] {
    return [
      { id: "edit", label: t("common.edit"), icon: <Pencil className="size-4" />, onSelect: () => startEdit(item) },
      { id: "pin", label: isPinned(item.pinned) ? t("life.board.unpin") : t("life.board.pin"), icon: <Pin className="size-4" />, disabled: busy, onSelect: () => onUpdate(item.id, { pinned: !isPinned(item.pinned) }) },
      ...CARD_TYPES.filter((ct) => ct.id !== item.type).map((ct, i) => ({
        id: `type-${ct.id}`, label: t("life.board.makeType", { type: boardTypeLabel(ct.id).toLowerCase() }), icon: <ct.icon className="size-4" />, separator: i === 0, disabled: busy,
        onSelect: () => onUpdate(item.id, { type: ct.id }),
      })),
      { id: "duplicate", label: t("life.board.duplicate"), icon: <Copy className="size-4" />, separator: true, disabled: creating, onSelect: () => onCreate({ type: (item.type as BoardCardType) || "note", title: item.title, body: item.body }) },
      {
        id: "delete", label: t("common.delete"), icon: <Trash2 className="size-4" />, destructive: true, separator: true,
        onSelect: () => void remove({ id: item.id, label: t("life.board.cardNamed", { name: item.title || boardTypeLabel(item.type) }), run: () => onDelete(item.id) }),
      },
    ]
  }

  function saveEdit() {
    if (!editingId || busy) return
    onUpdate(editingId, {
      title: editTitle.trim(),
      body: editBody.trim(),
    })
    setEditingId(null)
  }

  function onDragPointerDown(
    e: ReactPointerEvent<HTMLButtonElement>,
    item: PersonBoardCard,
  ) {
    e.preventDefault()
    e.stopPropagation()
    const pos = positions.get(item.id) ?? defaultPos(0)
    const target = e.currentTarget
    target.setPointerCapture(e.pointerId)
    dragRef.current = {
      id: item.id,
      startX: e.clientX,
      startY: e.clientY,
      origX: pos.x,
      origY: pos.y,
    }
    setDragPreview({ id: item.id, x: pos.x, y: pos.y })
  }

  function onDragPointerMove(e: ReactPointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current
    if (!drag) return
    const dx = e.clientX - drag.startX
    const dy = e.clientY - drag.startY
    const x = Math.max(0, drag.origX + dx)
    const y = Math.max(0, drag.origY + dy)
    setDragPreview({ id: drag.id, x, y })
  }

  function onDragPointerUp(e: ReactPointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current
    if (!drag) return
    try {
      e.currentTarget.releasePointerCapture(e.pointerId)
    } catch {
      /* already released */
    }
    const dx = e.clientX - drag.startX
    const dy = e.clientY - drag.startY
    const x = Math.max(0, Math.round(drag.origX + dx))
    const y = Math.max(0, Math.round(drag.origY + dy))
    dragRef.current = null
    setDragPreview(null)
    if (busy) return
    if (Math.abs(x - drag.origX) <= 2 && Math.abs(y - drag.origY) <= 2) return
    onUpdate(drag.id, { posX: x, posY: y })
  }

  return (
    <section className="space-y-3">
      <div className="flex items-end justify-between gap-2">
        <div>
          <h3 className="people-dossier-section-title">
            {t("life.board.title")}
            {ordered.length > 0 ? (
              <span className="ml-2 text-meta font-normal tabular-nums text-muted-foreground">
                {ordered.length}
              </span>
            ) : null}
          </h3>
        </div>
        <IconAction label={t("life.board.newCard")} pressed={showAdd} onClick={() => setShowAdd((v) => !v)}>
          <Plus />
        </IconAction>
      </div>

      {showAdd ? (
        <div className="people-block space-y-2 p-3">
          <div className="people-timeline-types">
            {CARD_TYPES.map((ct) => (
              <button
                key={ct.id}
                type="button"
                onClick={() => setType(ct.id)}
                className={cn(
                  "people-timeline-type inline-flex items-center gap-1",
                  type === ct.id && "is-active",
                )}
              >
                {boardTypeLabel(ct.id)}
              </button>
            ))}
          </div>
          <Input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t("life.board.titlePlaceholder")}
            autoFocus
          />
          <Textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder={type === "link" ? "https://…" : t("life.board.details")}
            className="min-h-[72px]"
          />
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={resetAdd}>
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={(!title.trim() && !body.trim()) || creating}
              onClick={handleCreate}
            >
              {creating ? t("life.board.adding") : t("common.add")}
            </Button>
          </div>
        </div>
      ) : null}

      {ordered.length === 0 ? null : (
        <div
          ref={boardRef}
          className="people-board-surface"
          style={{ height: boardHeight }}
        >
          {ordered.map((item) => {
            const editing = editingId === item.id
            const base = positions.get(item.id) ?? defaultPos(0)
            const pos =
              dragPreview?.id === item.id
                ? { x: dragPreview.x, y: dragPreview.y }
                : base
            const dragging = dragPreview?.id === item.id
            const actions = actionsFor(item)
            return (
              <EntityContextMenu key={item.id} actions={actions} disabled={editing}>
                <article
                  className={cn(
                    // A fill, no edge: no type stripe, no glass. The type is already written in the card.
                    "people-board-card group",
                    dragging && "is-dragging",
                  )}
                  style={{
                    width: CARD_W,
                    left: pos.x,
                    top: pos.y,
                  }}
                >
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1">
                      <button
                        type="button"
                        title={t("life.board.drag")}
                        className="cursor-grab touch-none rounded-sm p-1 text-muted-foreground active:cursor-grabbing hover:bg-foreground/5"
                        disabled={busy}
                        onPointerDown={(e) => onDragPointerDown(e, item)}
                        onPointerMove={onDragPointerMove}
                        onPointerUp={onDragPointerUp}
                        onPointerCancel={onDragPointerUp}
                      >
                        <GripVertical className="size-4" />
                      </button>
                      <span className="text-meta font-medium text-muted-foreground">
                        {boardTypeLabel(item.type)}
                      </span>
                    </div>
                    <div className={cn("flex items-center gap-1 transition-opacity focus-within:opacity-100 group-hover:opacity-100", isPinned(item.pinned) ? "opacity-100" : "opacity-0")}>
                      <button
                        type="button"
                        title={isPinned(item.pinned) ? t("life.board.unpin") : t("life.board.pin")}
                        className={cn(
                          "rounded-sm p-1 hover:bg-foreground/5",
                          isPinned(item.pinned)
                            ? "text-foreground"
                            : "text-muted-foreground",
                        )}
                        disabled={busy}
                        onClick={() =>
                          onUpdate(item.id, { pinned: !isPinned(item.pinned) })
                        }
                      >
                        <Pin
                          className={cn(
                            "size-4",
                            isPinned(item.pinned) && "fill-current",
                          )}
                        />
                      </button>
                      <EntityMenuButton actions={actions} className="size-6" />
                    </div>
                  </div>

                  {editing ? (
                    <div className="space-y-2">
                      <Input
                        value={editTitle}
                        onChange={(e) => setEditTitle(e.target.value)}
                        className="h-8"
                      />
                      <Textarea
                        value={editBody}
                        onChange={(e) => setEditBody(e.target.value)}
                        className="min-h-[64px]"
                      />
                      <div className="flex justify-end gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-7"
                          onClick={() => setEditingId(null)}
                        >
                          {t("common.cancel")}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          className="h-7"
                          onClick={saveEdit}
                        >
                          {t("common.save")}
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="w-full text-left"
                      onClick={() => startEdit(item)}
                    >
                      <div className="text-body font-medium ">
                        {item.title || boardTypeLabel(item.type)}
                      </div>
                      {item.body ? (
                        <p className="mt-1 line-clamp-4 whitespace-pre-wrap text-caption text-muted-foreground">
                          {item.type === "link" ? (
                            <span className="break-all text-primary">
                              {item.body}
                            </span>
                          ) : (
                            item.body
                          )}
                        </p>
                      ) : null}
                    </button>
                  )}
                </article>
              </EntityContextMenu>
            )
          })}
        </div>
      )}
    </section>
  )
}
