import { describe, expect, it, vi } from "vitest"
import { createPrivateExecutionRouter } from "../trpc/routers/private-execution"
import type { PrivateExecutionService } from "./service"
import type { CallerIdentity } from "../trpc"

describe("private owner API", () => {
  const fixture = () => {
    const service = {
      list: vi.fn(() => []),
      catalog: vi.fn(async () => []),
      start: vi.fn(),
      cancel: vi.fn(),
      output: vi.fn(() => "OWNER_ONLY_OUTPUT"),
      authorizeDevice: (id: string) => id === "paired-owner",
      subscribe: vi.fn(() => () => {}),
    }
    const router = createPrivateExecutionRouter(
      () => service as unknown as PrivateExecutionService,
    )
    return {
      service,
      caller: (identity: CallerIdentity) =>
        router.createCaller({ identity, getWindow: () => null }),
    }
  }
  it("refuses ordinary agent/internal and unpaired device output access", async () => {
    const f = fixture()
    await expect(
      f
        .caller({ kind: "internal", source: "agent" })
        .output({ runId: "private-run" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(
      f
        .caller({ kind: "device", deviceId: "unpaired" })
        .output({ runId: "private-run" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
    expect(f.service.output).not.toHaveBeenCalled()
  })
  it("returns owner requested output only through an authenticated owner query", async () => {
    const f = fixture()
    expect(
      await f
        .caller({ kind: "device", deviceId: "paired-owner" })
        .output({ runId: "private-run" }),
    ).toBe("OWNER_ONLY_OUTPUT")
    expect(
      await f.caller({ kind: "local-renderer", windowId: 1 }).list(),
    ).toEqual([])
  })
  it("keeps generic ACP unavailable rather than substituting another provider", async () => {
    const f = fixture()
    await expect(
      f.caller({ kind: "device", deviceId: "paired-owner" }).start({
        idempotencyKey: "key",
        chatId: "chat",
        subChatId: "sub",
        providerId: "custom-acp:any" as "codex",
        modelId: "model",
        instruction: "Summarize",
        durationMs: 10000,
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" })
    expect(f.service.start).not.toHaveBeenCalled()
  })
})
