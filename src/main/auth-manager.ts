import { readFileSync, writeFileSync, existsSync, mkdirSync } from "fs"
import { join, dirname } from "path"
import { userInfo, hostname } from "os"
import { isDemoMode } from "../shared/demo-mode"
import { getRuntime } from "./runtime"

export interface AuthUser {
  id: string
  email: string
  name: string | null
  imageUrl: string | null
  username: string | null
}

/**
 * Local profile manager.
 *
 * Replaces the old cloud AuthManager (upstream OAuth). The app is fully local:
 * a profile is auto-created on first launch and stored in userData/profile.json.
 * There are no tokens, no server calls, and the user is always "authenticated".
 */
export class AuthManager {
  private filePath: string
  private cachedUser: AuthUser | null = null
  /** profile.json was there before this launch: the app has run on this Mac already (the first-run wizard reads this). */
  readonly profileExisted: boolean

  constructor(_isDev: boolean = false) {
    this.filePath = join(getRuntime().host.paths.userData, "profile.json")
    this.profileExisted = existsSync(this.filePath)
    this.cachedUser = this.loadOrCreateProfile()
  }

  private loadOrCreateProfile(): AuthUser {
    try {
      if (existsSync(this.filePath)) {
        const data = JSON.parse(readFileSync(this.filePath, "utf-8"))
        if (data && typeof data.id === "string") {
          return data as AuthUser
        }
      }
    } catch (error) {
      console.error("[Profile] Failed to load local profile, recreating:", error)
    }

    const profile = this.createDefaultProfile()
    this.saveProfile(profile)
    return profile
  }

  private createDefaultProfile(): AuthUser {
    // Demo mode: a fixed demo profile, never this Mac's user and host names.
    if (isDemoMode()) {
      return { id: `local-demo-${Date.now().toString(36)}`, email: "demo@example.com", name: "Demo", imageUrl: null, username: "demo" }
    }
    let username = "user"
    try {
      username = userInfo().username || "user"
    } catch {
      // Fall back to "user"
    }

    return {
      id: `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      email: `${username}@${hostname() || "local"}`,
      name: username,
      imageUrl: null,
      username,
    }
  }

  private saveProfile(profile: AuthUser): void {
    try {
      const dir = dirname(this.filePath)
      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true })
      }
      writeFileSync(this.filePath, JSON.stringify(profile, null, 2), "utf-8")
    } catch (error) {
      console.error("[Profile] Failed to save local profile:", error)
    }
  }

  /**
   * Always authenticated - profiles are local.
   */
  isAuthenticated(): boolean {
    return true
  }

  getUser(): AuthUser | null {
    return this.cachedUser
  }

  /**
   * No cloud tokens in local mode. Callers treat null as "cloud unavailable"
   * and fall back to local behavior.
   */
  async getValidToken(): Promise<string | null> {
    return null
  }

  /**
   * Update the local profile.
   */
  async updateUser(updates: { name?: string }): Promise<AuthUser | null> {
    if (!this.cachedUser) return null
    this.cachedUser = {
      ...this.cachedUser,
      ...(updates.name !== undefined && { name: updates.name || null }),
    }
    this.saveProfile(this.cachedUser)
    return this.cachedUser
  }

  /**
   * No subscription plans in local mode.
   */
  async fetchUserPlan(): Promise<{ email: string; plan: string; status: string | null } | null> {
    return null
  }
}

// Global singleton instance
let authManagerInstance: AuthManager | null = null

/**
 * Initialize the global auth manager instance
 * Must be called once from main process initialization
 */
export function initAuthManager(isDev: boolean = false): AuthManager {
  if (!authManagerInstance) {
    authManagerInstance = new AuthManager(isDev)
  }
  return authManagerInstance
}

/**
 * Get the global auth manager instance
 * Returns null if not initialized
 */
export function getAuthManager(): AuthManager | null {
  return authManagerInstance
}

/**
 * The initialized auth manager, for code that runs only after
 * `initAuthManager()` (tRPC procedures). Throws instead of returning null.
 */
export function requireAuthManager(): AuthManager {
  if (!authManagerInstance) {
    throw new Error("Auth manager is not initialized")
  }
  return authManagerInstance
}
