/**
 * Edits of a board, pure (a new board in, a new board out): move, resize, set a field, text, fill. A node that is not in the file
 * (a child an instance draws from its component, id `I<instance>;<id>`) is edited through `overrides` of the instance, which is
 * how Figma stores it too.
 */
import { FIELD_SCHEMAS, type Board, type CanvasNode, type FieldName, type Paint } from "./model"

const isVirtual = (id: string): boolean => id.startsWith("I") && id.includes(";")

/** The top instance a virtual id belongs to and the key inside it: `I12:3;4:5;6:7` -> instance `12:3`, key `4:5;6:7`. */
export function splitVirtualId(id: string): { instance: string; key: string } | null {
  if (!isVirtual(id)) return null
  const semi = id.indexOf(";")
  return { instance: id.slice(1, semi), key: id.slice(semi + 1) }
}

/** Set fields of a node (or, for a virtual id, of the override at its key). Invalid values are dropped; returns the same board when nothing changes. */
export function setFields(board: Board, id: string, patch: Partial<Record<FieldName, unknown>>): Board {
  const valid: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(patch)) {
    if (!Object.hasOwn(FIELD_SCHEMAS, k) || k === "ext") continue
    if (v === undefined) { valid[k] = undefined; continue }
    const r = (FIELD_SCHEMAS[k as FieldName] as { safeParse: (x: unknown) => { success: boolean; data?: unknown } }).safeParse(v)
    if (r.success) valid[k] = r.data
  }
  if (Object.keys(valid).length === 0) return board
  const virtual = splitVirtualId(id)
  const targetId = virtual ? virtual.instance : id
  let changed = false
  const nodes = board.nodes.map((n) => {
    if (n.id !== targetId) return n
    changed = true
    if (virtual) {
      const overrides = { ...(n.overrides ?? {}) }
      overrides[virtual.key] = { ...(overrides[virtual.key] ?? {}), ...Object.fromEntries(Object.entries(valid).filter(([, v]) => v !== undefined)) }
      return { ...n, overrides } as CanvasNode
    }
    const next = { ...n } as Record<string, unknown>
    for (const [k, v] of Object.entries(valid)) { if (v === undefined) delete next[k]; else next[k] = v }
    return next as unknown as CanvasNode
  })
  return changed ? { ...board, nodes } : board
}

export const moveNode = (board: Board, id: string, x: number, y: number): Board => setFields(board, id, { x, y })
export const resizeNode = (board: Board, id: string, box: { x: number; y: number; w: number; h: number }): Board => setFields(board, id, box)

/** Text of a TEXT node (runs are reset: one run of the base style). */
export const setText = (board: Board, id: string, characters: string): Board => setFields(board, id, { characters, characterStyleOverrides: [], styleOverrideTable: {} })

/** The index of the fill that is drawn on top: the last visible SOLID one (Figma lists the bottom paint first), else the last SOLID; -1 when there is none. */
export function topSolidIndex(fills: readonly Paint[] | undefined): number {
  const list = fills ?? []
  for (let i = list.length - 1; i >= 0; i--) if (list[i]!.type === "SOLID" && list[i]!.visible !== false) return i
  for (let i = list.length - 1; i >= 0; i--) if (list[i]!.type === "SOLID") return i
  return -1
}

/**
 * The colour of the top SOLID fill, replaced (or a new top solid fill when there is none). The paint keeps what the picker does not
 * know: its opacity, blend mode, and the alpha of an `#rrggbbaa` colour. `current` is the node's fills as they are drawn (an instance's
 * child is not in the file: its fills come from the component) so the edit starts from what the owner sees.
 */
export function setSolidFill(board: Board, id: string, color: string, current?: readonly Paint[]): Board {
  const node = board.nodes.find((n) => n.id === id)
  const base = (current ?? node?.fills ?? []) as Paint[]
  const i = topSolidIndex(base)
  const alpha = i >= 0 && typeof base[i]!.color === "string" && /^#[0-9a-f]{8}$/i.test(base[i]!.color!) && /^#[0-9a-f]{6}$/i.test(color) ? base[i]!.color!.slice(7) : ""
  const next = `${color}${alpha}`
  const fills = i >= 0 ? base.map((p, k) => (k === i ? { ...p, color: next } : p)) : [...base, { type: "SOLID", color } as Paint]
  return setFields(board, id, { fills })
}

