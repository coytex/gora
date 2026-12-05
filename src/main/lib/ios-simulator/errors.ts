import { IOS_ERROR_HINTS, type IosErrorCode } from "../../../shared/executor-protocol"

/** A failure the panel and the agent are told about by code; the message is the short English detail (the hint is added by the caller). */
export class IosError extends Error {
  constructor(readonly code: IosErrorCode, message?: string) {
    super(message ?? IOS_ERROR_HINTS[code])
    this.name = "IosError"
  }
}

export interface RunResult { code: number | null; stdout: Buffer; stderr: string; timedOut: boolean }
export interface RunOptions { timeoutMs?: number; signal?: AbortSignal; /** Keep what was printed when the time runs out instead of failing (log streams). */ collectOnTimeout?: boolean; env?: Record<string, string> }
/** Runs a program with an argument list (never a shell). */
export type Run = (file: string, args: string[], options?: RunOptions) => Promise<RunResult>
