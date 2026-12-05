/** The controller of this process for each target, created on first use. */
import { createKvStore, createFileStore } from "./store"
import { createAgentToolsController, type AgentToolsController } from "./controller"
import { createMacTarget } from "./mac-target"
import { createServerTarget } from "./server-target"

let server: AgentToolsController | null = null
let mac: AgentToolsController | null = null

/** The server target: the process that runs the agents (also this Mac when the desktop runs without a server). */
export function getServerAgentTools(): AgentToolsController {
  server ??= createAgentToolsController({ adapter: createServerTarget(), store: createKvStore("server") })
  return server
}

/** Set once by the desktop app; null on a headless server. */
export function setMacAgentTools(controller: AgentToolsController | null): void {
  mac = controller
}

export function getMacAgentTools(): AgentToolsController | null {
  return mac
}

export function createMacAgentTools(options: { home: string; stateFile: string }): AgentToolsController {
  return createAgentToolsController({ adapter: createMacTarget({ home: options.home }), store: createFileStore(options.stateFile) })
}

/** Test seam. */
export function resetAgentToolsForTests(): void {
  server = null
  mac = null
}
