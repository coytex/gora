import { createGoraIcon } from "./create-icon"
import { Settings2 } from "./sections"

// Marks of the Spaces screen (Gora grid: 24px, 1.75 stroke, rounded).
export const LayoutGrid = createGoraIcon("LayoutGrid", <><rect x="3.5" y="3.5" width="7" height="7" rx="2"/><rect x="13.5" y="3.5" width="7" height="7" rx="2"/><rect x="3.5" y="13.5" width="7" height="7" rx="2"/><rect x="13.5" y="13.5" width="7" height="7" rx="2"/></>)
export const NotebookText = createGoraIcon("NotebookText", <><path d="M6 3.5h10.5a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H6v-17Z"/><path d="M6 3.5v17M3.5 8H6m-2.5 4H6m-2.5 4H6M10 8.5h5M10 12h5"/></>)
export const ListX = createGoraIcon("ListX", <><path d="M4 6.5h10M4 11.5h6M4 16.5h6"/><path d="m14.5 12.5 5 5m0-5-5 5"/></>)
export const MessagesSquare = createGoraIcon("MessagesSquare", <><path d="M14.5 9.5V6.8a2.3 2.3 0 0 0-2.3-2.3H5.8a2.3 2.3 0 0 0-2.3 2.3v5.4a2.3 2.3 0 0 0 2.3 2.3H7v3l3-3"/><path d="M9.5 14.2v.5a2.3 2.3 0 0 0 2.3 2.3H15l3.5 3v-3h-.2a2.2 2.2 0 0 0 2.2-2.2v-4.5a2.3 2.3 0 0 0-2.3-2.3h-6.4a2.3 2.3 0 0 0-2.3 2.3v1.9Z"/></>)
export const Sparkle = createGoraIcon("Sparkle", <path d="M12 3.5c.6 4.6 3.4 7.4 8.5 8.5-5.1 1.1-7.9 3.9-8.5 8.5-.6-4.6-3.4-7.4-8.5-8.5 5.1-1.1 7.9-3.9 8.5-8.5Z"/>)
/** Same glyph as Settings2: one adjust-controls function, one drawing. */
export const SlidersHorizontal = Settings2
export const Video = createGoraIcon("Video", <><rect x="3.5" y="6.5" width="12" height="11" rx="2.5"/><path d="m15.5 11 5-3v8l-5-3"/></>)
export const BoxPlus = createGoraIcon("BoxPlus", <><path d="M20 12.5V8L12 3.5 4 8v8l8 4.5 3-1.7"/><path d="m4 8 8 4.5L20 8M12 12.5v8M18 16v6m-3-3h6"/></>)

// Find-and-replace of the editor (two arrows across), the open-tabs list of the page tabs (a window with tabs), the Files section (a cabinet).
export const ReplaceText = createGoraIcon("ReplaceText", <><path d="m4 14 3-8 3 8M5 11.5h4M13 10h7m-2.5-2.5L20 10l-2.5 2.5M4 19h16"/></>)
export const PanelTopTabs = createGoraIcon("PanelTopTabs", <><rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M3.5 9.5h17M9 9.5v-5"/></>)
export const FileCabinet = createGoraIcon("FileCabinet", <><rect x="4" y="3.5" width="16" height="17" rx="2.5"/><path d="M4 12h16M10 7.5h4M10 16h4"/></>)

// «Развернуть меню» (a narrow rail beside a wide page, an arrow leads out of the rail) and the Spaces explorer (a panel with a folder tree).
// Each function has its own mark: PanelLeft stays with the inner-panel toggles of Files and the dock.
export const MenuUnfold = createGoraIcon("MenuUnfold", <><rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M8 4.5v15M11.5 12h5m-2-2 2 2-2 2"/></>)
export const SpacesExplorer = createGoraIcon("SpacesExplorer", <><rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M9.5 4.5v15M6.2 8.5h.1m-.1 3.5h.1m-.1 3.5h.1M13 8.5h4.5M15 12h2.5M15 15.5h2.5"/></>)
