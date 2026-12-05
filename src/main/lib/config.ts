/**
 * Shared configuration for the desktop app
 */
import { assertServiceUrlAllowed } from "./network-policy"

const IS_DEV = !!process.env.ELECTRON_RENDERER_URL

/**
 * Get an explicitly configured self-hosted API URL.
 * There is intentionally no hosted-service fallback.
 */
export function getApiUrl(): string {
  const configuredUrl = import.meta.env.MAIN_VITE_API_URL?.trim()
  if (!configuredUrl) {
    throw new Error(
      "Remote backend is disabled. Configure MAIN_VITE_API_URL to use a self-hosted backend.",
    )
  }

  // Build-time self-hosted backend: keep allowing LAN http deployments.
  return assertServiceUrlAllowed(configuredUrl, { allowInsecureHttp: true }).origin
}

/**
 * Check if running in development mode
 */
export function isDev(): boolean {
  return IS_DEV
}
