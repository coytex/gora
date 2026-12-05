import { TRPCError } from "@trpc/server"
import { publicProcedure, router } from "../index"
import type { PairingIssueResult } from "../../../../shared/phone-pairing"

/**
 * One-scan phone pairing — `pairing.issue` (add-phone-pairing design §2).
 *
 * Owner-only and device-authenticated: only a bootstrapped device (the
 * desktop) may mint pairing codes; agent tokens are refused, exactly like
 * `servers.*`. The implementation (code minting, rate limiting, SSH endpoint)
 * lives in the server runtime (`src/server/pairing.ts`) and is injected with
 * `configurePairing`; the desktop target leaves it unset, so the route exists
 * in the type graph but only ever runs on the server where the SSH endpoint
 * and the one-time code stores are.
 *
 * The response is the QR payload fields plus `expiresAt`; the renderer
 * assembles the `gora-pair:` string and renders the QR. Codes are returned to
 * the caller once and never logged.
 */
export interface PairingIssuer {
  /** Mint a bootstrap + pair code for the authenticated device. */
  issue(deviceId: string): PairingIssueResult
}

let pairingIssuer: (() => PairingIssuer | undefined) | null = null

/** Server runtime injects the real issuer at startup; teardown clears it. */
export function configurePairing(provider: (() => PairingIssuer | undefined) | null): void {
  pairingIssuer = provider
}

function requireIssuer(): PairingIssuer {
  const issuer = pairingIssuer?.()
  if (!issuer) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "Phone pairing is only available while Gora runs on a server",
    })
  }
  return issuer
}

const ownerProcedure = publicProcedure.use(({ ctx, next }) => {
  if (ctx.identity.kind !== "device") {
    throw new TRPCError({ code: "FORBIDDEN", message: "Phone pairing is owner-only" })
  }
  return next({ ctx: { ...ctx, deviceId: ctx.identity.deviceId } })
})

function mapError(error: unknown): never {
  if (error instanceof TRPCError) throw error
  const code = (error as { code?: unknown }).code
  const message = error instanceof Error ? error.message : "Could not issue a pairing code"
  if (code === "unconfigured") throw new TRPCError({ code: "PRECONDITION_FAILED", message })
  if (code === "rate_limited") throw new TRPCError({ code: "TOO_MANY_REQUESTS", message })
  throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message })
}

export const pairingRouter = router({
  /** Mint a one-time bootstrap + pair code and return the QR payload fields. */
  issue: ownerProcedure.mutation(({ ctx }): PairingIssueResult => {
    try {
      return requireIssuer().issue(ctx.deviceId)
    } catch (error) {
      return mapError(error)
    }
  }),
})
