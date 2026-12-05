/**
 * The kinds of the canvas. A kind names a card renderer: a layer registers its own (`registerCanvasKind("screen", …)`) and
 * every node or group whose `kind` is that name is drawn by it; a kind nobody registered is drawn as a plain card.
 * The registry is module-level on purpose: the kinds of a layer are known when its module is loaded.
 */
import type { ComponentType } from "react"
import type { MapPlane } from "./depth"
import type { CanvasGroup, CanvasNode } from "./model"
import type { LookShape } from "./look"

export interface NodeCardProps {
  node: CanvasNode
  w: number
  h: number
  /** The card is the picked one. */
  selected: boolean
  /** Something else is looked at: the card steps back. */
  dim: boolean
  /** The card is at the other end of a link of the looked-at card: what that link is and how many. */
  link?: string
  onClick: () => void
  onHover: (over: boolean) => void
}
export interface GroupCardProps {
  group: CanvasGroup
  w: number
  h: number
  /** An open group is a frame around its members; a folded one is a card. */
  open: boolean
  dim: boolean
  link?: string
  onClick: () => void
  onHover: (over: boolean) => void
}

export interface CanvasKind {
  /** The outline of a plain card of the kind (a table is a cylinder). */
  shape?: LookShape
  /** The size of the kind's cards on the layout. */
  size?: { w: number; h: number }
  /** The depth plane of its cards (see depth.ts); default: the API plane. */
  plane?: MapPlane
  /** Replaces the plain card. */
  node?: ComponentType<NodeCardProps>
  /** Replaces the plain group (frame and folded card). */
  group?: ComponentType<GroupCardProps>
}

/** The size of a plain card. */
export const CARD_W = 210
export const CARD_H = 54

const registry = new Map<string, CanvasKind>([["table", { shape: "cylinder", plane: "data" }]])

/** Registers (or replaces) a kind. Fields not given keep the plain defaults. */
export function registerCanvasKind(kind: string, def: CanvasKind): void {
  registry.set(kind, def)
}
export function getCanvasKind(kind: string | undefined): CanvasKind {
  return (kind !== undefined ? registry.get(kind) : undefined) ?? {}
}
export const sizeOfKind = (kind: string | undefined): { w: number; h: number } => getCanvasKind(kind).size ?? { w: CARD_W, h: CARD_H }
/** Forgets every kind a test added and restores the built-in ones. */
export function resetCanvasKindsForTests(): void {
  registry.clear()
  registry.set("table", { shape: "cylinder", plane: "data" })
}
