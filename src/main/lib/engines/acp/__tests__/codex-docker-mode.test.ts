import { describe, expect, it, vi } from "vitest"
import { CODEX_FULL_ACCESS_MODE, applyCodexDockerMode, codexNeedsFullAccess } from "../codex-docker-mode"

const ON = { DOCKER_HOST: "tcp://127.0.0.1:2375" }
const log = () => ({ warn: vi.fn() })
const provider = (currentModeId?: string) => ({ setMode: vi.fn(async () => {}), model: { sessionResponse: { modes: { currentModeId } } } })

describe("codex full access for the Docker runtime", () => {
  it("is needed only with the feature ON and the codex engine", () => {
    expect(codexNeedsFullAccess("codex", ON)).toBe(true)
    expect(codexNeedsFullAccess("kimi", ON)).toBe(false)
    expect(codexNeedsFullAccess("codex", {})).toBe(false)
    expect(codexNeedsFullAccess("codex", { DOCKER_HOST: "unix:///nope.sock" }, () => false)).toBe(false)
  })
  it("selects the adapter's full-access mode once per provider", async () => {
    const p = provider("agent")
    expect(await applyCodexDockerMode(p, "codex", log(), true)).toBe(true)
    expect(p.setMode).toHaveBeenCalledWith(CODEX_FULL_ACCESS_MODE)
    expect(CODEX_FULL_ACCESS_MODE).toBe("agent-full-access")
    await applyCodexDockerMode(p, "codex", log(), true)
    expect(p.setMode).toHaveBeenCalledTimes(1)
  })
  it("does nothing when gated off, or when the session already is in that mode", async () => {
    const off = provider("agent")
    expect(await applyCodexDockerMode(off, "codex", log(), false)).toBe(false)
    expect(off.setMode).not.toHaveBeenCalled()
    const already = provider(CODEX_FULL_ACCESS_MODE)
    await applyCodexDockerMode(already, "codex", log(), true)
    expect(already.setMode).not.toHaveBeenCalled()
  })
  it("logs a failure instead of throwing", async () => {
    const p = provider("agent")
    p.setMode.mockRejectedValueOnce(new Error("Mode not available"))
    const l = log()
    expect(await applyCodexDockerMode(p, "codex", l, true)).toBe(false)
    expect(l.warn).toHaveBeenCalled()
  })
})
