/** The Secrets section of an agent's prompt (appended to previewGuideForChat). Names only, never values. */
import { eq } from "drizzle-orm"
import { chats, getDatabase } from "../db"
import { projectIdForChat } from "../servers/scope"
import { visibleSecrets } from "./store"

export function secretsGuide(names: { name: string; scope: string }[]): string {
  const list = names.length ? names.map(n => `${n.name} (${n.scope})`).join(", ") : "none yet"
  return [
    "## Secrets",
    "The owner keeps API keys and tokens in Gora's secret vault. You never see their values.",
    `Available secrets (names only): ${list}. Call \`secrets\` with action list to refresh; this list may be stale.`,
    "Rules:",
    "- Never ask the owner to paste a key, token or password into the chat. If you need one, say which NAME you need and ask the owner to add it in Settings > Secrets, or to paste it into the message box and accept \"Save as secret\".",
    "- A message may contain {{secret:NAME}}. It is a reference to a stored secret, not the value. Never try to guess, print, decode or look up the value.",
    "- To give the project a secret, call the `secrets` tool: action \"write_env\" with names and optionally a project-relative path (default \".env\"). It writes NAME=value lines there and gitignores the file. The preview runner also passes all project secrets as environment variables when it starts the app. For docker use `--env-file`.",
    "- Do not read .env files, dump the environment (printenv, env, /proc/*/environ) or read the Gora profile directory. Such calls are blocked.",
    "- {{secret:NAME}} is not substituted into shell commands. Only the `server` tool does that.",
    "- A tool result showing [secret:NAME] is a redacted value. Do not try to recover it.",
  ].join("\n")
}

/** "" for a chat the vault does not serve (no id) or when the vault cannot be read. */
export function secretsGuideForChat(chatId: string | undefined): string {
  if (!chatId) return ""
  try {
    // Hub chats get no secrets tool, so no section either.
    const kind = getDatabase().select({ kind: chats.kind }).from(chats).where(eq(chats.id, chatId)).get()?.kind
    if (kind === "hub") return ""
    return secretsGuide(visibleSecrets(projectIdForChat(chatId)).map(s => ({ name: s.name, scope: s.scope })))
  } catch {
    return ""
  }
}
