import { describe, expect, it } from "vitest"
import { TRPCError } from "@trpc/server"
import { procedureErrorDataFromError } from "../../trpc"
import { dirtyDraftConflict, revisionConflict } from "../revision-conflict"

describe("revision conflict errors (D-03)", () => {
  it("is a tRPC CONFLICT with a Russian message that still contains the old token", () => {
    const error = revisionConflict()
    expect(error).toBeInstanceOf(TRPCError)
    expect(error.code).toBe("CONFLICT")
    expect(error.message).toMatch(/Заметка изменилась на другом устройстве/)
    expect(error.message).toContain("REVISION_CONFLICT")
    expect(procedureErrorDataFromError(error)).toEqual({ cause: "REVISION_CONFLICT" })
  })

  it("keeps the old title/content detail text and exposes a reason", () => {
    expect(revisionConflict("title").message).toContain("REVISION_CONFLICT: title changed on another client")
    expect(revisionConflict("content").message).toContain("REVISION_CONFLICT: content changed on another client")
    expect(procedureErrorDataFromError(revisionConflict("title"))).toEqual({ cause: "REVISION_CONFLICT", reason: "title" })
    expect(revisionConflict("folder").message).toMatch(/Папка/)
  })

  it("an unsaved draft is a CONFLICT too", () => {
    const error = dirtyDraftConflict()
    expect(error.code).toBe("CONFLICT")
    expect(error.message).toContain("DIRTY_DRAFT_CONFLICT")
    expect(procedureErrorDataFromError(error)).toEqual({ cause: "DIRTY_DRAFT_CONFLICT" })
  })
})
