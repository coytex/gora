/**
 * Студия, custom providers: the network side of a custom adapter. Every request goes through `keyedFetch`, which
 *  - checks the address right before sending (https, a public host: DNS answers in private, loopback, link-local, CGNAT or
 *    metadata ranges are refused; the same guard that protects result downloads),
 *  - never follows a redirect (the key travels with the request),
 *  - applies the auth scheme, so the spec only names the slot and the key never appears in a template, a log or an error.
 * The caller's rate limiter is asked first.
 */
import type { StudioCustomAuth } from "../../../../../shared/studio-custom-providers"
import { assertPublicHttps } from "../../download"
import { pinnedFetch } from "../../pinned-fetch"
import { StudioFailure } from "../../errors"
import type { FetchLike } from "../../http"

export type AddressGuard = (url: URL) => Promise<void>

export const defaultAddressGuard = (resolve?: (host: string) => Promise<string[]>): AddressGuard => async (url) => {
  try {
    await assertPublicHttps(url, resolve)
  } catch (error) {
    if (error instanceof StudioFailure) throw new StudioFailure("bad-request", "The provider's address is not a public https address")
    throw error
  }
}

export interface RateLimiter { take(): void }

/** A sliding window: at most `perMinute` calls in any 60 seconds. */
export function createRateLimiter(perMinute: number, now: () => number = Date.now): RateLimiter {
  const stamps: number[] = []
  return {
    take() {
      const at = now()
      while (stamps.length && at - stamps[0]! >= 60_000) stamps.shift()
      if (stamps.length >= perMinute) throw new StudioFailure("rate-limited", "Gora's own per-minute limit for this provider is reached", Math.max(1000, 60_000 - (at - stamps[0]!)))
      stamps.push(at)
    },
  }
}

export interface KeyedFetchOptions {
  fetch?: FetchLike
  guard: AddressGuard
  auth: StudioCustomAuth
  key: string
  limiter?: RateLimiter
}

const urlOf = (input: string | URL | Request): URL => new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url)

export function keyedFetch(options: KeyedFetchOptions): FetchLike {
  const doFetch = options.fetch ?? pinnedFetch()
  return (async (input: string | URL | Request, init: RequestInit = {}) => {
    options.limiter?.take()
    const url = urlOf(input)
    const headers = new Headers(init.headers)
    const { auth, key } = options
    if (auth.scheme === "bearer") headers.set("Authorization", `Bearer ${key}`)
    else if (auth.scheme === "header") headers.set(auth.name, `${auth.prefix}${key}`)
    else url.searchParams.set(auth.name, key)
    await options.guard(url)
    return doFetch(url.toString(), { ...init, headers, redirect: "error" })
  }) as FetchLike
}

/** The Authorization header for downloading from the provider's own host (only the bearer and Authorization-header schemes can use it). */
export function downloadAuthorizationFor(auth: StudioCustomAuth, key: string, baseUrl: string, url: URL): string | null {
  const host = new URL(baseUrl).hostname
  if (url.protocol !== "https:" || !(url.hostname === host || url.hostname.endsWith(`.${host}`))) return null
  if (auth.scheme === "bearer") return `Bearer ${key}`
  if (auth.scheme === "header" && auth.name.toLowerCase() === "authorization") return `${auth.prefix}${key}`
  return null
}
