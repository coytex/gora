/**
 * `@mcpc-tech/acp-ai-provider` prints a warning through `console.log` every
 * time an agent process is initialised without an `authMethodId`, followed by
 * a pretty-printed JSON dump of the agent's auth methods. Gora leaves the
 * method unset on purpose for agents that use their own CLI login (Kimi,
 * Codex with a ChatGPT login), so the warning is expected there; on the
 * server it was most of the log. The library has no logger option, so the
 * filter sits on the console: the line is printed once per process, without
 * the dump. Every other line passes through untouched.
 */
const AUTH_METHOD_WARNING = "[acp-ai-provider] Warning: authMethodId is not configured."

type LogTarget = Pick<Console, "log">
const filtered = new WeakSet<LogTarget>()

/** Idempotent per console. Returns a function that removes the filter (tests). */
export function installAcpProviderLogFilter(target: LogTarget = console): () => void {
  if (filtered.has(target)) return () => {}
  filtered.add(target)
  const original = target.log
  let warned = false
  const log: Console["log"] = (...args) => {
    if (typeof args[0] === "string" && args[0].startsWith(AUTH_METHOD_WARNING)) {
      if (warned) return
      warned = true
      original.call(target, args[0])
      return
    }
    original.apply(target, args)
  }
  target.log = log
  return () => {
    if (target.log === log) target.log = original
    filtered.delete(target)
  }
}
