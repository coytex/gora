"use client"

/**
 * Row / card actions for the life sections (finance, habits, people, calendar,
 * reminders, memory): one action list rendered both as a right-click context
 * menu (wrap the row in <EntityContextMenu>) and as a ⋯ dropdown
 * (<EntityMenuButton>), so both always offer the same actions.
 *
 * Deferred deletes (no restore API on the server): `useDeferredDelete(scope)`
 * hides the item locally, shows the undo toast and deletes only when the toast
 * expires; «Отменить» brings the item back without touching the server.
 */
import { useCallback, useSyncExternalStore, type ReactNode } from "react"
import { MoreHorizontal } from "../../icons/gora"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "../../components/ui/context-menu"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu"
import { deleteWithUndo } from "../../components/ui/undo-toast"
import { cn } from "../../lib/utils"
import { useT } from "../../lib/i18n"

export interface EntityAction {
  id: string
  label: string
  icon?: ReactNode
  onSelect: () => void
  destructive?: boolean
  disabled?: boolean
  /** Draw a separator above this item. */
  separator?: boolean
  hidden?: boolean
}

const destructiveClass = "text-destructive focus:text-destructive data-[highlighted]:text-destructive"

export function visibleActions(actions: EntityAction[]) {
  return actions.filter((a) => !a.hidden)
}

/** Right-click menu around a row/card (the child element itself is the trigger). */
export function EntityContextMenu({ actions, children, disabled }: { actions: EntityAction[]; children: ReactNode; disabled?: boolean }) {
  const items = visibleActions(actions)
  if (disabled || !items.length) return <>{children}</>
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="min-w-[11rem]">
        {items.map((a, i) => (
          <div key={a.id} className="contents">
            {a.separator && i > 0 ? <ContextMenuSeparator /> : null}
            <ContextMenuItem disabled={a.disabled} onSelect={() => a.onSelect()} className={cn(a.destructive && destructiveClass)}>
              {a.icon}
              {a.label}
            </ContextMenuItem>
          </div>
        ))}
      </ContextMenuContent>
    </ContextMenu>
  )
}

/** ⋯ button with the same actions. Stops propagation so it never triggers the row's own click. */
export function EntityMenuButton({ actions, className, label, align = "end" }: {
  actions: EntityAction[]
  className?: string
  label?: string
  align?: "start" | "center" | "end"
}) {
  const t = useT()
  const items = visibleActions(actions)
  if (!items.length) return null
  label ??= t("calendarBoards.lifeActions.actions")
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={label}
          title={label}
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          className={cn(
            "inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground data-[state=open]:bg-foreground/[0.06] data-[state=open]:text-foreground",
            className,
          )}
        >
          <MoreHorizontal className="size-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align} className="min-w-[11rem]" onClick={(e) => e.stopPropagation()}>
        {items.map((a, i) => (
          <div key={a.id} className="contents">
            {a.separator && i > 0 ? <DropdownMenuSeparator /> : null}
            <DropdownMenuItem disabled={a.disabled} onSelect={() => a.onSelect()} className={cn(a.destructive && destructiveClass)}>
              {a.icon}
              {a.label}
            </DropdownMenuItem>
          </div>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

// ── deferred delete with undo ─────────────────────────────────────────────

const hidden = new Map<string, Set<string>>()
const listeners = new Set<() => void>()
const snapshots = new Map<string, ReadonlySet<string>>()
const EMPTY: ReadonlySet<string> = new Set()

function setHidden(scope: string, id: string, on: boolean) {
  let set = hidden.get(scope)
  if (!set) { set = new Set(); hidden.set(scope, set) }
  if (on) set.add(id)
  else set.delete(id)
  snapshots.set(scope, new Set(set))
  for (const l of listeners) l()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Ids currently hidden by a pending deferred delete in `scope`. */
export function hiddenIds(scope: string): ReadonlySet<string> {
  return snapshots.get(scope) ?? EMPTY
}

export interface DeferredDeleteOptions {
  id: string
  label: string
  /** The real delete — use the vanilla `trpcClient` so it still runs after unmount. */
  run: () => Promise<unknown> | unknown
  /** After the delete (invalidate queries). */
  onDone?: () => void
  onUndone?: () => void
  description?: string
}

/** Non-hook form (for code outside components). */
export function deferredDelete(scope: string, opts: DeferredDeleteOptions) {
  setHidden(scope, opts.id, true)
  return deleteWithUndo({
    label: opts.label,
    description: opts.description,
    deferred: true,
    run: async () => {
      try {
        await opts.run()
        opts.onDone?.()
      } finally {
        // Let the refetch land first so the row does not flash back.
        setTimeout(() => setHidden(scope, opts.id, false), 1500)
      }
    },
    onUndone: () => {
      setHidden(scope, opts.id, false)
      opts.onUndone?.()
    },
  })
}

/** `{ hiddenIds, remove }` — `remove(opts)` = `deferredDelete(scope, opts)`; filter lists by `hiddenIds`. */
export function useDeferredDelete(scope: string) {
  const ids = useSyncExternalStore(subscribe, () => hiddenIds(scope), () => EMPTY)
  const remove = useCallback((opts: DeferredDeleteOptions) => deferredDelete(scope, opts), [scope])
  return { hiddenIds: ids, remove }
}
