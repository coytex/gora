import type { ChildProcess } from "node:child_process"

/**
 * Watch the agent process behind an `@mcpc-tech/acp-ai-provider` provider.
 *
 * The provider spawns its agent lazily (`model.agentProcess`) and attaches no
 * exit handler, so when the process dies mid-turn (crash, OOM, manual kill)
 * the pending prompt never settles and the run would stay `running` forever.
 * This polls until the process exists, then reports its exit once. Returns a
 * disposer; call it when the turn ends.
 */
export function watchAcpAgentProcess(
  provider: unknown,
  onExit: (info: { code: number | null; signal: NodeJS.Signals | null }) => void,
  pollMs = 500,
): () => void {
  let disposed = false
  let attached: ChildProcess | null = null
  let timer: ReturnType<typeof setInterval> | null = null

  const handler = (code: number | null, signal: NodeJS.Signals | null) => {
    if (disposed) return
    dispose()
    onExit({ code, signal })
  }

  const tryAttach = (): boolean => {
    const child = (provider as { model?: { agentProcess?: ChildProcess | null } } | null)?.model?.agentProcess
    if (!child) return false
    attached = child
    if (child.exitCode !== null || child.signalCode !== null) {
      handler(child.exitCode, child.signalCode)
      return true
    }
    child.once("exit", handler)
    return true
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    if (timer) clearInterval(timer)
    timer = null
    attached?.removeListener("exit", handler)
  }

  if (!tryAttach()) {
    timer = setInterval(() => {
      if (disposed || tryAttach()) {
        if (timer) clearInterval(timer)
        timer = null
      }
    }, pollMs)
    timer.unref?.()
  }
  return dispose
}
