import type { ComponentType } from "react"
import type { InterfaceMode } from "../layers-model"
import { brandMode } from "./brand"
import { buildMode } from "./build"
import { linksMode } from "./links"
import { DesignListMode } from "./list-mode"
import { screensMode } from "./screens"

/** The modes of the interface and links layers that a view can be registered for. */
export type DesignModeId = InterfaceMode | "links"

export interface DesignModeViewProps {
  projectId: string
  chatId: string | null
  layer: "interface" | "links"
  onOpenMode: (mode: DesignModeId) => void
  selectedKey: string | null
  onSelectKey: (key: string | null) => void
  /** Opens the server layer with the card of this key picked (a planned request's proposed card, a table). */
  onOpenServer?: (key: string) => void
}

export interface DesignModeDetailProps {
  projectId: string
  selectedKey: string
  onClose: () => void
  chatId: string | null
  /** Picks another key of the mode (a neighbour the panel lists). */
  onSelectKey?: (key: string | null) => void
  onOpenServer?: (key: string) => void
}

export interface DesignModeEntry {
  component: ComponentType<DesignModeViewProps>
  /** The view draws on the canvas and owns its pan and zoom: the tab does not scroll it as a column. */
  canvas?: boolean
  detail?: ComponentType<DesignModeDetailProps>
}

/**
 * What each mode shows out of the box: one folder per mode (brand, screens, links, build), each exporting its entry. A
 * mode whose folder is not filled in yet shows the design list; the list mode itself has no entry and always shows it.
 */
const BUILT_IN: ReadonlyArray<readonly [DesignModeId, DesignModeEntry]> = [
  ["brand", brandMode],
  ["screens", screensMode],
  ["layout", buildMode],
  ["links", linksMode],
]
const modes = new Map<DesignModeId, DesignModeEntry>(BUILT_IN)

/** Registers (or replaces) the view of a mode; a layer that needs to swap its view at run time uses this, the folders do not. */
export function registerDesignMode(id: DesignModeId, entry: DesignModeEntry): void {
  modes.set(id, entry)
}

export function getDesignMode(id: DesignModeId): DesignModeEntry | undefined {
  return modes.get(id)
}

export function resolveDesignModeView(id: DesignModeId): ComponentType<DesignModeViewProps> {
  return modes.get(id)?.component ?? DesignListMode
}

/** Forgets what a test registered and puts the folders' entries back. */
export function __resetDesignModesForTests(): void {
  modes.clear()
  for (const [id, entry] of BUILT_IN) modes.set(id, entry)
}
