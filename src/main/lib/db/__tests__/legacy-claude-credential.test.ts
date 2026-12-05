/**
 * Startup move of the legacy `claude_code_credentials` row into
 * `anthropic_accounts`. better-sqlite3 is built for Electron's ABI, so run with:
 *   ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron node_modules/vitest/vitest.mjs run src/main/lib/db/__tests__/legacy-claude-credential.test.ts
 */
import Database from "better-sqlite3"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { migrateLegacyClaudeCredential } from "../legacy-claude-credential"

let sqlite: Database.Database

function createTables(): void {
  sqlite.exec(`
    CREATE TABLE claude_code_credentials (id text PRIMARY KEY DEFAULT 'default' NOT NULL, oauth_token text NOT NULL, connected_at integer, user_id text);
    CREATE TABLE anthropic_accounts (id text PRIMARY KEY NOT NULL, email text, display_name text, oauth_token text NOT NULL, connected_at integer, last_used_at integer, desktop_user_id text);
    CREATE TABLE anthropic_settings (id text PRIMARY KEY DEFAULT 'singleton' NOT NULL, active_account_id text, updated_at integer);
  `)
}

const accounts = () => sqlite.prepare("SELECT * FROM anthropic_accounts").all() as Array<Record<string, unknown>>
const legacyRows = () => sqlite.prepare("SELECT * FROM claude_code_credentials").all()
const settings = () => sqlite.prepare("SELECT * FROM anthropic_settings WHERE id = 'singleton'").get() as Record<string, unknown> | undefined

beforeEach(() => {
  sqlite = new Database(":memory:")
  createTables()
})
afterEach(() => sqlite.close())

describe("migrateLegacyClaudeCredential", () => {
  it("moves a lone legacy row into the account store as ciphertext and activates it", () => {
    sqlite.prepare("INSERT INTO claude_code_credentials (id, oauth_token, connected_at, user_id) VALUES ('default', 'ENCRYPTED-BLOB', 1700000000, 'user-1')").run()
    const logs: string[] = []
    expect(migrateLegacyClaudeCredential(sqlite, { log: (line) => logs.push(line) })).toBe("moved")
    const [account] = accounts()
    expect(accounts()).toHaveLength(1)
    expect(account).toMatchObject({ oauth_token: "ENCRYPTED-BLOB", connected_at: 1700000000, desktop_user_id: "user-1", display_name: "Anthropic Account" })
    expect(settings()?.active_account_id).toBe(account.id)
    expect(legacyRows()).toEqual([])
    expect(logs.join("\n")).not.toContain("ENCRYPTED-BLOB")
    // Idempotent: a second start finds nothing to do.
    expect(migrateLegacyClaudeCredential(sqlite)).toBe("none")
    expect(accounts()).toHaveLength(1)
  })

  it("drops the legacy mirror without touching existing accounts or the active choice", () => {
    sqlite.prepare("INSERT INTO anthropic_accounts (id, oauth_token, display_name) VALUES ('acc-1', 'A', 'One'), ('acc-2', 'B', 'Two')").run()
    sqlite.prepare("INSERT INTO anthropic_settings (id, active_account_id, updated_at) VALUES ('singleton', 'acc-2', 1)").run()
    sqlite.prepare("INSERT INTO claude_code_credentials (id, oauth_token) VALUES ('default', 'B')").run()
    expect(migrateLegacyClaudeCredential(sqlite)).toBe("removed")
    expect(accounts().map((row) => row.id)).toEqual(["acc-1", "acc-2"])
    expect(settings()?.active_account_id).toBe("acc-2")
    expect(legacyRows()).toEqual([])
  })

  it("does nothing without a legacy row or without the legacy table", () => {
    expect(migrateLegacyClaudeCredential(sqlite)).toBe("none")
    sqlite.exec("DROP TABLE claude_code_credentials")
    expect(migrateLegacyClaudeCredential(sqlite)).toBe("none")
  })
})
