/**
 * Студия: fetching a generated file from the URL a provider gave. The URL is the provider's word, so it is treated like input
 * from a stranger: https only, at most three redirects, never a private, loopback or link-local address (checked on the
 * resolved addresses, again at every hop), a size cap while streaming, and the provider's Authorization header only on the
 * provider's own hosts (asked again after every redirect, so a hop elsewhere loses it).
 */
import { createWriteStream } from "node:fs"
import { open, rm } from "node:fs/promises"
import { lookup } from "node:dns/promises"
import { BlockList, isIP } from "node:net"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { isPrivateAddress } from "../../../shared/push-endpoint"
import type { StudioKind } from "../../../shared/studio"
import { StudioFailure } from "./errors"
import type { FetchLike } from "./http"
import { sniffMime } from "./media"
import { pinnedFetch } from "./pinned-fetch"

export const IMAGE_MAX_BYTES = 50 * 1024 * 1024
export const VIDEO_MAX_BYTES = 600 * 1024 * 1024
export const AUDIO_MAX_BYTES = 200 * 1024 * 1024
const MAX_REDIRECTS = 3
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000

export interface DownloadOptions {
  kind: StudioKind
  /** Where the bytes go (a temp file the caller owns); removed again on any failure. */
  destPath: string
  authorization?: (url: URL) => string | null
  fetch?: FetchLike
  resolve?: (host: string) => Promise<string[]>
  maxBytes?: number
}

export interface Downloaded { bytes: number; mime: string }

/** Ranges isPrivateAddress does not know: NAT64, 6to4 and IPv4-compatible IPv6 can all carry an internal IPv4 address. */
const SPECIAL_V6 = new BlockList()
SPECIAL_V6.addSubnet("64:ff9b::", 96, "ipv6")
SPECIAL_V6.addSubnet("64:ff9b:1::", 48, "ipv6")
SPECIAL_V6.addSubnet("2002::", 16, "ipv6")
SPECIAL_V6.addSubnet("::", 96, "ipv6")
SPECIAL_V6.addSubnet("100::", 64, "ipv6")

export const blockedAddress = (address: string): boolean => isPrivateAddress(address) || (isIP(address) === 6 && SPECIAL_V6.check(address, "ipv6"))

export const defaultResolve = async (host: string): Promise<string[]> => (await lookup(host, { all: true })).map((entry) => entry.address)

function privateName(host: string): boolean {
  return host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".lan") || !host.includes(".")
}

/** Throws unless `url` is a public https address. */
export async function assertPublicHttps(url: URL, resolve: (host: string) => Promise<string[]> = defaultResolve): Promise<void> {
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "")
  if (url.protocol !== "https:" || url.username || url.password) throw new StudioFailure("download-failed", "The output address is not a plain https URL")
  const literal = /^[\d.]+$/.test(host) || host.includes(":")
  if (blockedAddress(host) || (!literal && privateName(host))) throw new StudioFailure("download-failed", "The output address points at a private network")
  if (literal) return
  let addresses: string[]
  try {
    addresses = await resolve(host)
  } catch {
    throw new StudioFailure("download-failed", "The output address does not resolve")
  }
  if (addresses.length === 0 || addresses.some((address) => blockedAddress(address))) throw new StudioFailure("download-failed", "The output address points at a private network")
}

/**
 * Whether the sniffed type is what the kind needs. A webm or mp4 container may hold only sound, so an audio output may
 * sniff as a video container: the job runner relabels it after a probe.
 */
export function acceptsMime(kind: StudioKind, mime: string | null): boolean {
  if (!mime) return false
  if (mime.startsWith(`${kind}/`)) return true
  return kind === "audio" && (mime === "video/webm" || mime === "video/mp4")
}

export async function downloadToFile(rawUrl: string, options: DownloadOptions): Promise<Downloaded> {
  const doFetch = options.fetch ?? pinnedFetch(options.resolve)
  const maxBytes = options.maxBytes ?? (options.kind === "video" ? VIDEO_MAX_BYTES : options.kind === "audio" ? AUDIO_MAX_BYTES : IMAGE_MAX_BYTES)
  const failed = (message: string, code: ConstructorParameters<typeof StudioFailure>[0] = "download-failed") => new StudioFailure(code, message)
  try {
    let url: URL
    try {
      url = new URL(rawUrl)
    } catch {
      throw failed("The output address is not a URL")
    }
    for (let hop = 0; ; hop += 1) {
      await assertPublicHttps(url, options.resolve)
      const authorization = options.authorization?.(url) ?? null
      const response = await doFetch(url, {
        redirect: "manual",
        headers: authorization ? { Authorization: authorization } : {},
        signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      })
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel().catch(() => {})
        const location = response.headers.get("location")
        if (!location || hop >= MAX_REDIRECTS) throw failed("Too many redirects while downloading the output")
        url = new URL(location, url)
        continue
      }
      if (!response.ok || !response.body) {
        await response.body?.cancel().catch(() => {})
        throw failed(`The output could not be downloaded (HTTP ${response.status})`)
      }
      const header = (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase()
      if (/^(text|application\/(json|xml|xhtml))/.test(header) || header.startsWith("multipart/")) throw failed(`The output is not a ${options.kind} (${header})`)
      const declaredLength = Number(response.headers.get("content-length"))
      if (Number.isFinite(declaredLength) && declaredLength > maxBytes) throw failed("The output is larger than Studio stores", "too-large")
      let received = 0
      const counter = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          received += chunk.byteLength
          if (received > maxBytes) controller.error(failed("The output is larger than Studio stores", "too-large"))
          else controller.enqueue(chunk)
        },
      })
      await pipeline(Readable.fromWeb(response.body.pipeThrough(counter) as never), createWriteStream(options.destPath))
      const handle = await open(options.destPath, "r")
      const head = Buffer.alloc(32)
      try {
        await handle.read(head, 0, 32, 0)
      } finally {
        await handle.close()
      }
      // The bytes decide: a Content-Type is a label, and an error page can wear any label.
      const mime = sniffMime(head)
      if (!acceptsMime(options.kind, mime)) throw failed(`The output is not a ${options.kind}`)
      return { bytes: received, mime: mime! }
    }
  } catch (error) {
    await rm(options.destPath, { force: true })
    if (error instanceof StudioFailure) throw error
    // pipeline() wraps the counter's StudioFailure; surface it, not the wrapper.
    const cause = (error as { cause?: unknown }).cause
    if (cause instanceof StudioFailure) throw cause
    const name = error instanceof Error ? error.name : ""
    throw new StudioFailure(name === "TimeoutError" || name === "AbortError" ? "timeout" : "download-failed", error instanceof Error ? error.message.slice(0, 200) : null)
  }
}
