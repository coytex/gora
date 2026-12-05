/**
 * The canvas shared by the layers of the Схема tab (server map, screens, links): the neutral model, the kinds a layer
 * registers its cards with, the view that lays out and draws it, the detail panel shell and the pins.
 */
export { CanvasView, type CanvasViewProps, type EdgeSaid } from "./canvas-view"
export { DetailPanel, DetailPanelFrame, type DetailSection } from "./detail-panel"
export { foldCanvas } from "./fold"
export { getCanvasKind, registerCanvasKind, type CanvasKind, type GroupCardProps, type NodeCardProps } from "./kinds"
export { PinList, PinMarker, type Pin } from "./pins"
export type { CanvasEdge, CanvasGroup, CanvasModel, CanvasNode, CanvasStatus, CanvasTone } from "./model"
