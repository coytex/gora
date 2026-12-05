import { getPreviewRegistry } from "../preview-host"
import { DesktopPreviewDriver, type DesktopDriverOptions, type DriverRegistry } from "./desktop-driver"

export { DesktopPreviewDriver, checkAgentUrl } from "./desktop-driver"
export type { AgentPreviewEvent, PreviewDriver, DriverRegistry } from "./desktop-driver"

/** The driver of this app's window. The registry is looked up per call: it is installed by the Electron entry, after the executor is built. */
export function createDesktopPreviewDriver(options: DesktopDriverOptions = {}): DesktopPreviewDriver {
  const registry: DriverRegistry = {
    has: (id) => getPreviewRegistry()?.has(id) ?? false,
    get: (id) => getPreviewRegistry()!.get(id),
    emitAgent: (event) => getPreviewRegistry()?.emitAgent(event),
  }
  return new DesktopPreviewDriver(registry, options)
}
