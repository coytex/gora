import { describe, expect, it } from "vitest"
import { summarizeCommand } from "../agent-bash-summary"

describe("summarizeCommand", () => {
  it("drops leading cd hops so the row shows the real command", () => {
    expect(summarizeCommand("cd /srv/gora/files/x && sed -n 1,12p a.ts && grep -n Vary b.ts"))
      .toBe("sed -n 1,12p a.ts && grep -n Vary b.ts")
    expect(summarizeCommand('cd "/a b" && cd c; npm test')).toBe("npm test")
  })

  it("keeps the first line of multi-line commands", () => {
    expect(summarizeCommand("python3 - <<'EOF'\nprint(1)\nEOF")).toBe("python3 - <<'EOF'")
    expect(summarizeCommand("ls \\\n  -la")).toBe("ls -la")
  })

  it("leaves a bare cd alone", () => {
    expect(summarizeCommand("cd /tmp")).toBe("cd /tmp")
    expect(summarizeCommand("")).toBe("")
  })
})
