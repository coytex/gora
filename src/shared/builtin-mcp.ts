/**
 * Built-in MCP servers that Gora's MCP policy (Settings → MCP → «Где работает», and Инструменты агентов) gates; shared by main
 * and the renderer. Every built-in is policy-gated now; the default scope is everywhere, so nothing changes until the owner
 * narrows one.
 */
export const POLICY_GATED_BUILTINS: ReadonlySet<string> = new Set(["blender", "interix", "scrapling", "decisions"])

/** Built-ins the main chat (hub) and document chats never get, whatever the policy says. Only Blender, as before. */
export const HUB_EXCLUDED_BUILTINS: ReadonlySet<string> = new Set(["blender"])
