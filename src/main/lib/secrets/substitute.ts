/**
 * {{secret:NAME}} substitution for the `server` (SSH) tool only: the command runs on the owner's server and
 * its output is redacted before the agent sees it. NEVER used for local agent shells (that would show the
 * value to the agent).
 */
import { parseTokens } from "../../../shared/secrets/token"
import { resolveNamed } from "./resolve"
import { touch } from "./store"

export interface SubstituteOptions {
  projectId: string | null
  chatId?: string
}

/** Replaces tokens in each text. Throws Error("Unknown secret NAME") for a missing one (the message has no value). */
export function substituteSecrets(texts: string[], opts: SubstituteOptions): string[] {
  const names = [...new Set(texts.flatMap(t => parseTokens(t).map(m => m.name)))]
  if (names.length === 0) return texts
  const { found, missing } = resolveNamed(opts.projectId, names)
  if (missing.length) throw new Error(`Unknown secret ${missing.join(", ")}. Use the secrets tool (list) to see the available names.`)
  const values = new Map(found.map(f => [f.name, f.value]))
  touch(found.map(f => f.id), "ssh_exec", { chatId: opts.chatId, tool: "server" })
  return texts.map(text => {
    let out = ""
    let at = 0
    for (const m of parseTokens(text)) {
      out += text.slice(at, m.start) + (values.get(m.name) ?? "")
      at = m.end
    }
    return out + text.slice(at)
  })
}
