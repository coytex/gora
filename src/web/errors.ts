/**
 * Errors the web transport produces itself. They have the shape the desktop facade gives the renderer
 * (src/main/server-connection/facade-router.ts): PRECONDITION_FAILED with `data.cause`, so every place that already
 * checks SERVER_OFFLINE / SERVER_UNAUTHENTICATED keeps working unchanged.
 */
import { TRPCClientError } from "@trpc/client"
import type { AnyRouter } from "@trpc/server"
import { TRPC_ERROR_CODES_BY_KEY } from "@trpc/server/rpc"

export type WebErrorCause = "SERVER_OFFLINE" | "SERVER_UNAUTHENTICATED" | "SERVER_VERSION_MISMATCH" | "WEB_UNAVAILABLE"

export function webClientError(cause: WebErrorCause, message: string, extra: Record<string, unknown> = {}): TRPCClientError<AnyRouter> {
  return TRPCClientError.from({
    error: {
      message,
      code: TRPC_ERROR_CODES_BY_KEY.PRECONDITION_FAILED,
      data: { code: "PRECONDITION_FAILED", httpStatus: 412, cause, ...extra },
    },
  } as never)
}

export type TransportFailure = "offline" | "unauthenticated" | "version-mismatch"

const NETWORK_MESSAGE = /failed to fetch|network|load failed|closed|disconnect|econn|socket|timeout|aborted/i

function responseStatus(error: TRPCClientError<AnyRouter>): number | null {
  const meta = error.meta as { response?: { status?: number } } | undefined
  return typeof meta?.response?.status === "number" ? meta.response.status : null
}

/** What a failed call means for the connection, or null when it is an ordinary procedure error. */
export function classifyTransportError(error: unknown): { kind: TransportFailure; message: string } | null {
  const message = error instanceof Error ? error.message : String(error)
  if (error instanceof TRPCClientError) {
    const data = (error.data ?? null) as { code?: string; cause?: unknown } | null
    if (data && typeof data.cause === "string" && /^SERVER_/.test(data.cause)) {
      const kind = data.cause === "SERVER_UNAUTHENTICATED" ? "unauthenticated" : data.cause === "SERVER_VERSION_MISMATCH" ? "version-mismatch" : "offline"
      return { kind, message }
    }
    const status = responseStatus(error)
    if (status === 426 || /protocol_version_mismatch/.test(message)) return { kind: "version-mismatch", message }
    if (status === 401 || data?.code === "UNAUTHORIZED") return { kind: "unauthenticated", message }
    if (data && typeof data.code === "string") return null
    const cause = (error as { cause?: unknown }).cause as { code?: number; name?: string } | undefined
    if (cause && typeof cause.code === "number" && cause.code === 4401) return { kind: "unauthenticated", message }
    if (cause instanceof TypeError || NETWORK_MESSAGE.test(message) || (cause && NETWORK_MESSAGE.test(String(cause.name ?? "")))) return { kind: "offline", message }
    return null
  }
  if (error instanceof TypeError || NETWORK_MESSAGE.test(message)) return { kind: "offline", message }
  return null
}

/** The error the renderer sees: transport failures become the facade's SERVER_* causes; others pass through. */
export function toRendererError(error: unknown): unknown {
  const failure = classifyTransportError(error)
  if (!failure) return error
  if (error instanceof TRPCClientError && (error.data as { cause?: unknown } | null)?.cause) return error
  if (failure.kind === "unauthenticated") return webClientError("SERVER_UNAUTHENTICATED", "This device is not accepted by the Gora server")
  if (failure.kind === "version-mismatch") return webClientError("SERVER_VERSION_MISMATCH", "The Gora server speaks another protocol version")
  return webClientError("SERVER_OFFLINE", `The Gora server is unreachable (${failure.message})`)
}
