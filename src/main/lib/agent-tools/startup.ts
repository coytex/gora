/** The headless server's background step: install what is missing, quietly, after the start. */
import { createLogger } from "../log"
import { getServerAgentTools } from "./registry-instances"

const log = createLogger("agent-tools")

/** Starts a moment after the server is up; a failure never reaches the start-up. Returns a function that cancels a pending start. */
export function startServerAgentTools(options: { delayMs?: number } = {}): () => void {
  const timer = setTimeout(() => {
    void getServerAgentTools()
      .ensureAll()
      .catch((error) => log.warn("default agent tools:", error))
  }, options.delayMs ?? 5_000)
  timer.unref?.()
  return () => clearTimeout(timer)
}
