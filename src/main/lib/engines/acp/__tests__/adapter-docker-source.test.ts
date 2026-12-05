import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

// The adapter suites cannot load better-sqlite3 everywhere, so the wiring is pinned at source level.
const source = readFileSync(join(__dirname, "..", "adapter.ts"), "utf8")

describe("codex Docker mode wiring in the ACP adapter", () => {
  it("applies full access in the chat turn and the child run, never for hub chats or plan mode", () => {
    expect(source.match(/applyCodexDockerMode\(/g)).toHaveLength(2)
    expect(source).toMatch(/!adopting && !hubChat && input\.mode !== "plan"\) await applyCodexDockerMode\(provider, input\.engine/)
    expect(source).toMatch(/turn\.input\.mode !== "plan"\) await applyCodexDockerMode\(provider, engine/)
  })
  it("keeps the hub chats without the preview guide", () => {
    expect(source).toMatch(/acpEngineGuide\(hubChat \|\| scope\.agent \? undefined : previewGuideForChat/)
  })
})
