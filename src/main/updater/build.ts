/** Build identity baked into the bundle by electron-vite (electron.vite.config.ts). */

/** Monotonic build number (`GORA_BUILD_NUMBER`); 0 in dev and in builds made without one. */
export function currentBuildNumber(): number {
  return Number.parseInt(process.env.GORA_BUILD_NUMBER ?? "0", 10) || 0
}

/**
 * `gora-build-marker=<version>+<build>`, a literal string inside the packaged main bundle.
 * `scripts/release/verify-desktop-artifact.mjs` reads it back out of the artifact before a
 * release is published, so the build number given to the publisher is the one the app reports.
 */
export function buildMarker(): string {
  return process.env.GORA_BUILD_MARKER ?? "gora-build-marker=dev+0"
}
