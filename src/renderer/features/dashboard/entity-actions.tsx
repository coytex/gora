"use client"

/**
 * One action list → the same items in a right-click ContextMenu and a ⋯ DropdownMenu.
 *
 *   const actions: EntityAction[] = [
 *     { id: "rename", label: "Переименовать…", icon: <Pencil />, onSelect: rename },
 *     { id: "move", label: "Переместить в", children: [...] },
 *     { id: "delete", label: "Удалить", destructive: true, separatorBefore: true, onSelect: remove },
 *   ]
 *   <EntityContextMenu actions={actions}><Row /></EntityContextMenu>
 *   <EntityActionsButton actions={actions} label="Действия: Доска" />
 *
 * Both are lazy: a list of 50 rows must not mount 50 Radix menu trees (Provider, Presence, Popper, ...) that re-render with the list.
 * The row renders light (the context menu adds one handler to the child, the ⋯ button is a plain button) and the real Radix menu
 * mounts on first use: the first right click, or the pointer / keyboard reaching the ⋯ button.
 */
import { cloneElement, isValidElement, useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react"
import { MoreHorizontal } from "../../icons/gora"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "../../components/ui/context-menu"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu"
import { cn } from "../../lib/utils"

export interface EntityAction {
  id: string
  label: ReactNode
  icon?: ReactNode
  onSelect?: () => void
  disabled?: boolean
  destructive?: boolean
  separatorBefore?: boolean
  /** Hover/title hint (e.g. why the action is disabled). */
  hint?: string
  children?: EntityAction[]
  hidden?: boolean
}

const destructiveClass = "text-destructive focus:text-destructive"

function visible(actions: EntityAction[]) {
  return actions.filter((action) => !action.hidden)
}

function ContextItems({ actions }: { actions: EntityAction[] }) {
  return <>{visible(actions).map((action, index) => (
    <ContextItem key={action.id} action={action} first={index === 0} />
  ))}</>
}

function ContextItem({ action, first }: { action: EntityAction; first: boolean }) {
  const separator = action.separatorBefore && !first ? <ContextMenuSeparator /> : null
  if (action.children) {
    const children = visible(action.children)
    return <>{separator}<ContextMenuSub>
      <ContextMenuSubTrigger disabled={action.disabled || children.length === 0} title={action.hint}>
        {action.icon}{action.label}
      </ContextMenuSubTrigger>
      <ContextMenuSubContent className="max-h-80 overflow-y-auto"><ContextItems actions={children} /></ContextMenuSubContent>
    </ContextMenuSub></>
  }
  return <>{separator}<ContextMenuItem disabled={action.disabled} title={action.hint}
    className={cn("gap-2", action.destructive && destructiveClass)}
    onSelect={() => action.onSelect?.()}>
    {action.icon}{action.label}
  </ContextMenuItem></>
}

function DropdownItems({ actions }: { actions: EntityAction[] }) {
  return <>{visible(actions).map((action, index) => (
    <DropdownItem key={action.id} action={action} first={index === 0} />
  ))}</>
}

function DropdownItem({ action, first }: { action: EntityAction; first: boolean }) {
  const separator = action.separatorBefore && !first ? <DropdownMenuSeparator /> : null
  if (action.children) {
    const children = visible(action.children)
    return <>{separator}<DropdownMenuSub>
      <DropdownMenuSubTrigger disabled={action.disabled || children.length === 0} title={action.hint}>
        {action.icon}{action.label}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="max-h-80 overflow-y-auto"><DropdownItems actions={children} /></DropdownMenuSubContent>
    </DropdownMenuSub></>
  }
  return <>{separator}<DropdownMenuItem disabled={action.disabled} title={action.hint}
    className={cn("gap-2", action.destructive && destructiveClass)}
    onSelect={() => action.onSelect?.()}>
    {action.icon}{action.label}
  </DropdownMenuItem></>
}

/** Wraps a single element with a right-click menu built from `actions`. The Radix menu mounts on the first right click. */
export function EntityContextMenu({ actions, children, disabled }: { actions: EntityAction[]; children: ReactNode; disabled?: boolean }) {
  const [mounted, setMounted] = useState(false)
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLSpanElement>(null)
  const point = useRef<{ x: number; y: number } | null>(null)
  const off = disabled || visible(actions).length === 0

  // The menu opens where the first right click was: the same event is replayed on the (now mounted) trigger, so Radix reads the point itself.
  const replay = useCallback(() => {
    const at = point.current
    const el = anchor.current
    if (!at || !el) return
    point.current = null
    el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y, button: 2 }))
  }, [])
  useLayoutEffect(() => { if (mounted) replay() }, [mounted, replay])

  if (off) return <>{children}</>
  if (!isValidElement<{ onContextMenu?: (event: ReactMouseEvent) => void }>(children)) {
    return <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="min-w-48"><ContextItems actions={actions} /></ContextMenuContent>
    </ContextMenu>
  }
  const own = children.props.onContextMenu
  const trigger = cloneElement(children, {
    "data-state": open ? "open" : "closed",
    onContextMenu: (event: ReactMouseEvent) => {
      own?.(event)
      // Handled below an inner menu (or stopped by the row itself): leave it to that one, as Radix does
      if (event.defaultPrevented) return
      event.preventDefault()
      point.current = { x: event.clientX, y: event.clientY }
      if (mounted) replay()
      else setMounted(true)
    },
  } as Record<string, unknown>)
  return <>
    {trigger}
    {mounted && <ContextMenu onOpenChange={setOpen}>
      {/* Not in the layout: it only receives the replayed right click and carries the menu's anchor */}
      <ContextMenuTrigger asChild><span ref={anchor} hidden onContextMenu={(event) => event.stopPropagation()} /></ContextMenuTrigger>
      <ContextMenuContent className="min-w-48"><ContextItems actions={actions} /></ContextMenuContent>
    </ContextMenu>}
  </>
}

/** The ⋯ button with the same actions as the context menu. */
export function EntityActionsButton({ actions, label, className, align = "end", trigger }: {
  actions: EntityAction[]
  label: string
  className?: string
  align?: "start" | "center" | "end"
  /** Custom trigger element (rendered asChild); defaults to a small ⋯ icon button. */
  trigger?: ReactNode
}) {
  if (visible(actions).length === 0) return null
  if (trigger) return <ActionsMenu actions={actions} align={align} trigger={trigger} />
  return <LazyActionsButton actions={actions} label={label} className={className} align={align} />
}

function ActionsMenu({ actions, align, trigger, defaultOpen }: { actions: EntityAction[]; align: "start" | "center" | "end"; trigger: ReactNode; defaultOpen?: boolean }) {
  return <DropdownMenu defaultOpen={defaultOpen}>
    <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
    <DropdownMenuContent align={align} className="min-w-48" onClick={(event) => event.stopPropagation()}>
      <DropdownItems actions={actions} />
    </DropdownMenuContent>
  </DropdownMenu>
}

const BUTTON_BASE = "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring/70"

/** A plain ⋯ button until the pointer comes to it (or a key / press opens it): then the Radix dropdown takes its place. */
function LazyActionsButton({ actions, label, className, align }: { actions: EntityAction[]; label: string; className?: string; align: "start" | "center" | "end" }) {
  // "ready": hovered, the dropdown is mounted closed; "open": mounted by a press or key and opens at once
  const [stage, setStage] = useState<null | "ready" | "open">(null)
  const guard = useRef<(() => void) | null>(null)
  useEffect(() => () => guard.current?.(), [])

  const button = <button type="button" aria-label={label} title={label}
    aria-haspopup="menu" aria-expanded={false} data-state="closed"
    onClick={(event) => event.stopPropagation()}
    onPointerEnter={(event) => {
      // Swapping the button out would drop keyboard focus: a focused button keeps its element until a press or key
      if (document.activeElement === event.currentTarget) return
      setStage((value) => value ?? "ready")
    }}
    onPointerDown={(event) => {
      event.stopPropagation()
      if (event.button !== 0 || event.ctrlKey) return
      // The button is replaced under the pointer: the click that ends this press must not reach the row behind it
      const swallow = (click: Event) => {
        // A click inside the opened menu is the owner choosing an item, not the tail of this press
        if ((click.target as Element | null)?.closest?.('[role="menu"]')) return
        click.stopPropagation(); click.preventDefault(); stop()
      }
      const timer = setTimeout(() => stop(), 600)
      const stop = () => { window.removeEventListener("click", swallow, true); clearTimeout(timer); guard.current = null }
      window.addEventListener("click", swallow, true)
      guard.current = stop
      setStage("open")
    }}
    onKeyDown={(event) => {
      event.stopPropagation()
      if (event.key === "Enter" || event.key === " " || event.key === "ArrowDown") {
        event.preventDefault()
        setStage("open")
      }
    }}
    className={cn(BUTTON_BASE, className)}>
    <MoreHorizontal className="size-4" />
  </button>

  if (!stage) return button
  return <ActionsMenu actions={actions} align={align} defaultOpen={stage === "open"} trigger={
    <button type="button" aria-label={label} title={label}
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
      className={cn(BUTTON_BASE, className)}>
      <MoreHorizontal className="size-4" />
    </button>
  } />
}
