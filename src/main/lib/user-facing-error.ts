/**
 * An error whose message is already worded for the owner, in the interface
 * language, so it can be shown as is. Anything else (system errors, raw
 * details) is replaced with a generic message before it reaches the UI.
 */
export type UserFacingError = Error & { userFacing: true }

export const userFacingError = (message: string): UserFacingError => Object.assign(new Error(message), { userFacing: true as const })

export const isUserFacingError = (error: unknown): error is UserFacingError =>
  error instanceof Error && (error as { userFacing?: unknown }).userFacing === true
