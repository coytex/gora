import type Database from "better-sqlite3"
import { createId } from "./utils"

/**
 * One-time move of the legacy single-account row (`claude_code_credentials`,
 * migration 0004) into the account store (`anthropic_accounts`, 0006). Runs on
 * every start after the schema migrations and is idempotent: the legacy row
 * is removed once it has been copied or found redundant. The table itself is
 * kept (no DROP). The row holds a token encrypted by the runtime SecretStore;
 * it is copied as ciphertext and never decrypted or logged here.
 */
export function migrateLegacyClaudeCredential(sqlite: Database.Database, options: { log?: (message: string) => void } = {}): "moved" | "removed" | "none" {
  const log = options.log ?? (() => {})
  const tableExists = sqlite
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'claude_code_credentials'")
    .get()
  if (!tableExists) return "none"
  const legacy = sqlite
    .prepare("SELECT oauth_token, connected_at, user_id FROM claude_code_credentials WHERE id = 'default'")
    .get() as { oauth_token: string | null; connected_at: number | null; user_id: string | null } | undefined
  if (!legacy?.oauth_token) return "none"

  const result = sqlite.transaction((): "moved" | "removed" => {
    const { count } = sqlite.prepare("SELECT count(*) AS count FROM anthropic_accounts").get() as { count: number }
    let outcome: "moved" | "removed" = "removed"
    if (count === 0) {
      const id = createId()
      const nowSeconds = Math.floor(Date.now() / 1000)
      sqlite
        .prepare(
          "INSERT INTO anthropic_accounts (id, email, display_name, oauth_token, connected_at, last_used_at, desktop_user_id) " +
            "VALUES (?, NULL, 'Anthropic Account', ?, ?, NULL, ?)",
        )
        .run(id, legacy.oauth_token, legacy.connected_at ?? nowSeconds, legacy.user_id)
      sqlite
        .prepare(
          "INSERT INTO anthropic_settings (id, active_account_id, updated_at) VALUES ('singleton', ?, ?) " +
            "ON CONFLICT(id) DO UPDATE SET active_account_id = excluded.active_account_id, updated_at = excluded.updated_at",
        )
        .run(id, nowSeconds)
      outcome = "moved"
    }
    // Every later writer kept this row as a mirror of the active account; once
    // copied (or when accounts already exist) nothing reads it any more.
    sqlite.prepare("DELETE FROM claude_code_credentials WHERE id = 'default'").run()
    return outcome
  })()
  log(result === "moved"
    ? "[DB] moved the legacy Claude credential into anthropic_accounts"
    : "[DB] removed the legacy Claude credential mirror (anthropic_accounts already holds the account)")
  return result
}
