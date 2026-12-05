/**
 * The one Claude account store: `anthropic_accounts` plus the active-account
 * pointer in `anthropic_settings`. Tokens are stored encrypted by the runtime
 * SecretStore and never leave the main process; `credentials.ts` decrypts the
 * active one for `createClaudeLaunch`, the hub LLM and private execution.
 * The legacy `claude_code_credentials` row is moved here at startup
 * (lib/db/legacy-claude-credential.ts) and no longer read or written.
 */
import { eq, sql } from "drizzle-orm"
import { getAuthManager } from "../../auth-manager"
import { getRuntime } from "../../runtime"
import { anthropicAccounts, anthropicSettings, getDatabase } from "../db"
import { createId } from "../db/utils"

export interface ClaudeAccountView {
  id: string
  email: string | null
  displayName: string | null
  connectedAt: string | null
  lastUsedAt: string | null
}

const toView = (row: {
  id: string
  email: string | null
  displayName: string | null
  connectedAt: Date | null
  lastUsedAt?: Date | null
}): ClaudeAccountView => ({
  id: row.id,
  email: row.email,
  displayName: row.displayName,
  connectedAt: row.connectedAt?.toISOString() ?? null,
  lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
})

function encryptToken(token: string): string {
  const { secrets } = getRuntime()
  if (!secrets.isAvailable()) throw new Error("Secure credential storage is unavailable")
  return secrets.encryptString(token).toString("base64")
}

function setActivePointer(accountId: string | null): void {
  getDatabase()
    .insert(anthropicSettings)
    .values({ id: "singleton", activeAccountId: accountId, updatedAt: new Date() })
    .onConflictDoUpdate({ target: anthropicSettings.id, set: { activeAccountId: accountId, updatedAt: new Date() } })
    .run()
}

export function listClaudeAccounts(): ClaudeAccountView[] {
  return getDatabase()
    .select({
      id: anthropicAccounts.id,
      email: anthropicAccounts.email,
      displayName: anthropicAccounts.displayName,
      connectedAt: anthropicAccounts.connectedAt,
      lastUsedAt: anthropicAccounts.lastUsedAt,
    })
    .from(anthropicAccounts)
    .orderBy(anthropicAccounts.connectedAt)
    .all()
    .map(toView)
}

/** The active account's row (with its encrypted token), or null when none is connected. */
export function getActiveClaudeAccountRow(): typeof anthropicAccounts.$inferSelect | null {
  const db = getDatabase()
  const settings = db.select().from(anthropicSettings).where(eq(anthropicSettings.id, "singleton")).get()
  if (!settings?.activeAccountId) return null
  return db.select().from(anthropicAccounts).where(eq(anthropicAccounts.id, settings.activeAccountId)).get() ?? null
}

export function getActiveClaudeAccount(): ClaudeAccountView | null {
  const row = getActiveClaudeAccountRow()
  return row ? toView(row) : null
}

export function countClaudeAccounts(): number {
  const result = getDatabase().select({ count: sql<number>`count(*)` }).from(anthropicAccounts).get()
  return result?.count ?? 0
}

/**
 * Store a Claude OAuth token as a new account. The headless server has no
 * local profile manager; the owner column is nullable, so a sign-in landing
 * on the server stores the token without one.
 */
export function storeClaudeOAuthToken(
  oauthToken: string,
  options: { setAsActive?: boolean; displayName?: string } = {},
): string {
  const user = getAuthManager()?.getUser() ?? null
  const id = createId()
  getDatabase()
    .insert(anthropicAccounts)
    .values({
      id,
      oauthToken: encryptToken(oauthToken),
      displayName: options.displayName ?? "Anthropic Account",
      connectedAt: new Date(),
      desktopUserId: user?.id ?? null,
    })
    .run()
  if (options.setAsActive ?? true) setActivePointer(id)
  return id
}

export function setActiveClaudeAccount(accountId: string): void {
  const db = getDatabase()
  const account = db.select({ id: anthropicAccounts.id }).from(anthropicAccounts).where(eq(anthropicAccounts.id, accountId)).get()
  if (!account) throw new Error("Account not found")
  setActivePointer(accountId)
  db.update(anthropicAccounts).set({ lastUsedAt: new Date() }).where(eq(anthropicAccounts.id, accountId)).run()
}

export function renameClaudeAccount(accountId: string, displayName: string): void {
  const result = getDatabase().update(anthropicAccounts).set({ displayName }).where(eq(anthropicAccounts.id, accountId)).run()
  if (result.changes === 0) throw new Error("Account not found")
}

/** Remove an account; when it was active, the first remaining account (if any) becomes active. */
export function removeClaudeAccount(accountId: string): void {
  const db = getDatabase()
  const settings = db.select().from(anthropicSettings).where(eq(anthropicSettings.id, "singleton")).get()
  db.delete(anthropicAccounts).where(eq(anthropicAccounts.id, accountId)).run()
  if (settings?.activeAccountId === accountId) {
    const next = db.select({ id: anthropicAccounts.id }).from(anthropicAccounts).limit(1).get()
    setActivePointer(next?.id ?? null)
  }
}

/** Disconnect = remove the active account. Returns false when none was active. */
export function disconnectActiveClaudeAccount(): boolean {
  const active = getActiveClaudeAccountRow()
  if (!active) return false
  removeClaudeAccount(active.id)
  return true
}
