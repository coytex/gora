import { describe, expect, it } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"
import type { FileStatus } from "../../../../shared/changes-types"
import { getStatusColor, getStatusIndicator, getStatusTitle } from "./status"

describe("file status indicator", () => {
  const cases: [FileStatus, string][] = [
    ["modified", "text-muted-foreground"],
    ["added", "text-positive"],
    ["untracked", "text-positive"],
    ["deleted", "text-negative"],
    ["renamed", "text-muted-foreground"],
    ["copied", "text-muted-foreground"],
  ]

  it.each(cases)("%s is drawn as a quiet dot with a token colour and no bare letter", (status, color) => {
    const html = renderToStaticMarkup(<>{getStatusIndicator(status)}</>)
    expect(html).toContain(color)
    expect(html).toContain("rounded-full")
    expect(html).not.toContain("font-mono")
    expect(html).not.toMatch(/>[А-ЯA-Z]</)
    expect(getStatusColor(status)).toBe(color)
  })

  it("decodes the status in the title", () => {
    expect(getStatusTitle("modified")).toBe("Изменён")
    expect(getStatusTitle("deleted")).toBe("Удалён")
    expect(renderToStaticMarkup(<>{getStatusIndicator("deleted")}</>)).toContain('title="Удалён"')
  })

  it("never uses palette colours", () => {
    for (const [status] of cases) {
      expect(getStatusColor(status)).not.toMatch(/(green|red|yellow|blue|purple)-\d/)
    }
  })
})
