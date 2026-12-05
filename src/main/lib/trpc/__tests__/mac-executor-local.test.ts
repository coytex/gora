import { TRPCError } from "@trpc/server"
import { describe, expect, it } from "vitest"
import { tm, withLocale } from "../../i18n"
import { userFacingError } from "../../user-facing-error"
import { ownerFacing } from "../routers/mac-executor-local"

const failing = (error: unknown) => ownerFacing(async () => { throw error })

describe("mac-executor-local errors", () => {
  it("passes an error worded for the owner through in either language", async () => {
    const english = withLocale("en", () => tm("srvVault.lifecycle.pairFirst"))
    expect(english).not.toMatch(/[А-Яа-яЁё]/)
    await expect(withLocale("en", () => failing(userFacingError(tm("srvVault.lifecycle.pairFirst"))))).rejects.toMatchObject({ code: "BAD_REQUEST", message: english })
    await expect(failing(userFacingError("Pair this Mac with a server first"))).rejects.toMatchObject({ code: "BAD_REQUEST", message: "Pair this Mac with a server first" })
    await expect(failing(userFacingError("Сначала свяжите Mac с сервером"))).rejects.toMatchObject({ message: "Сначала свяжите Mac с сервером" })
    // The controls' own precondition errors are already translated.
    await expect(failing(new TRPCError({ code: "PRECONDITION_FAILED", message: "Unavailable" }))).rejects.toMatchObject({ message: "Unavailable" })
  })

  it("hides raw system errors behind the generic message, in the current language", async () => {
    await expect(failing(new Error("EACCES: permission denied, open '/x/settings.bin'"))).rejects.toMatchObject({ code: "BAD_REQUEST", message: tm("srvConnection.macExecutorLocal.changeFailed") })
    await expect(withLocale("en", () => failing(new Error("Ошибка без пометки")))).rejects.toMatchObject({ message: withLocale("en", () => tm("srvConnection.macExecutorLocal.changeFailed")) })
    expect(withLocale("en", () => tm("srvConnection.macExecutorLocal.changeFailed"))).not.toBe(tm("srvConnection.macExecutorLocal.changeFailed"))
  })

  it("returns the result when nothing fails", async () => {
    await expect(ownerFacing(async () => ({ ok: true }))).resolves.toEqual({ ok: true })
  })
})
