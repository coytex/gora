import { createGoraIcon } from "./create-icon"

// Blueprint layers: the server (stacked slabs), the interface (a window), the links (screen, request, data joined)
export const LayerServer = createGoraIcon("LayerServer", <><rect x="4" y="4" width="16" height="6" rx="2"/><rect x="4" y="14" width="16" height="6" rx="2"/><path d="M8 7h4m-4 10h4"/><circle cx="16.5" cy="7" r=".7" fill="currentColor" stroke="none"/><circle cx="16.5" cy="17" r=".7" fill="currentColor" stroke="none"/></>)
export const LayerInterface = createGoraIcon("LayerInterface", <><rect x="3.5" y="4.5" width="17" height="15" rx="3"/><path d="M3.5 9h17"/><rect x="6.5" y="12" width="4.5" height="4.5" rx="1"/><rect x="13" y="12" width="4.5" height="4.5" rx="1"/></>)
export const LayerLinks = createGoraIcon("LayerLinks", <><rect x="3" y="4" width="6" height="5" rx="1.5"/><circle cx="18" cy="12" r="2.8"/><rect x="3" y="15" width="6" height="5" rx="1.5"/><path d="M9 6.5h3.5a2.5 2.5 0 0 1 2.5 2.5l.3.8M9 17.5h3.5a2.5 2.5 0 0 0 2.5-2.5l.3-.8"/></>)
// Import from Figma: the Figma mark drawn in strokes (the plugin receiver in the header of the interface layer)
export const FigmaImport = createGoraIcon("FigmaImport", <><path d="M9 3h3v6H9a3 3 0 0 1 0-6z"/><path d="M12 3h3a3 3 0 0 1 0 6h-3z"/><path d="M9 9h3v6H9a3 3 0 0 1 0-6z"/><circle cx="15" cy="12" r="3"/><path d="M9 15h3v3a3 3 0 1 1-3-3z"/></>)
