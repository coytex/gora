import { RELEASE_PUBLIC_KEY_BASE64 } from "./release-key"

/**
 * Release public keys pinned in the desktop app. An update is installed only when its manifest signature
 * verifies under one of these keys (`verifyManifestSignature`, src/main/lib/updates/signing.ts). The one place the
 * key is written is `release-key.ts` (`RELEASE_PUBLIC_KEY_BASE64`, also what the server trusts and what Gora Mobile
 * pins: `scripts/release/check-pinned-key.mjs` compares them before every publish). The private half stays on the
 * server host (`/root/.gora-release/ed25519`, root only); it is separate from the macOS code-signing identity and
 * the mobile enrollment key.
 *
 * To rotate, ship a build listing both the outgoing and the new key here before releases signed with the new key are
 * published. A client with no pinned key must refuse every update.
 */
export const PINNED_RELEASE_PUBLIC_KEYS: readonly string[] = [RELEASE_PUBLIC_KEY_BASE64]
