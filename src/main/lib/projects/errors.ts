/**
 * Errors of project creation. `message` is always plain Russian for the owner
 * (it is shown in toasts on the Mac and the phone); `code` maps onto a tRPC
 * error code in `routers/projects.ts`.
 */
export type ProjectCreateErrorCode = "BAD_REQUEST" | "CONFLICT" | "NOT_FOUND" | "FORBIDDEN" | "PRECONDITION_FAILED" | "INTERNAL_SERVER_ERROR" | "TIMEOUT"

export class ProjectCreateError extends Error {
  constructor(readonly code: ProjectCreateErrorCode, message: string) {
    super(message)
    this.name = "ProjectCreateError"
  }
}

export function isProjectCreateError(error: unknown): error is ProjectCreateError {
  return error instanceof ProjectCreateError
}
