import { readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import * as styles from "../../../lib/overlay-styles"

const root = fileURLToPath(new URL("../../..", import.meta.url))
const read = (rel: string) => readFileSync(join(root, rel), "utf8")

describe("overlay item tokens", () => {
  it("items use token classes only", () => {
    const all = Object.values(styles).join(" ")
    expect(all).not.toMatch(/neutral-|zinc-|gray-|slate-|dark:/)
    expect(styles.overlayItemHighlighted).toContain("bg-popover-foreground/10")
    expect(styles.overlayItemHover).toContain("hover:bg-popover-foreground/10")
    expect(styles.overlayContentBase).toContain("bg-popover")
    expect(styles.overlayContentBase).toContain("text-popover-foreground")
  })
})

describe("menu contents follow the palette", () => {
  for (const file of ["components/ui/dropdown-menu.tsx", "components/ui/context-menu.tsx"]) {
    it(`${file} does not force the dark class`, () => {
      const src = read(file)
      expect(src).not.toMatch(/py-1 dark"/)
      expect(src).not.toMatch(/["' ]dark["' ]/)
    })
  }
  it("popover does not force dark", () => {
    expect(read("components/ui/popover.tsx")).not.toMatch(/&& "dark"/)
  })
})

// Guard: overlay surfaces must not pin neutral colours or a nested "dark" scope again.
const OVERLAY_FILES = [
  "components/ui/dropdown-menu.tsx", "components/ui/context-menu.tsx", "components/ui/popover.tsx",
  "components/ui/select.tsx", "components/ui/tooltip.tsx", "components/ui/command.tsx",
  "components/ui/hover-card.tsx", "lib/overlay-styles.ts",
  "features/dashboard/entity-actions.tsx", "features/file-viewer/components/file-viewer-body.tsx",
  "features/file-viewer/components/file-search-dialog.tsx", "features/agents/ui/archive-popover.tsx",
  "features/agents/mentions/agents-file-mention.tsx", "features/agents/commands/agents-slash-command.tsx",
  "features/agents/components/create-branch-dialog.tsx", "features/agents/ui/text-selection-popover.tsx",
  "components/ui/resizable-sidebar.tsx", "components/ui/resizable-bottom-panel.tsx",
  "features/sidebar/agents-subchats-sidebar.tsx", "features/agents/search/chat-search-bar.tsx",
  "features/agents/ui/quick-comment-input.tsx", "features/agents/ui/preview-toolbar.tsx",
  "features/structure/structure-flow-panel.tsx", "features/dashboard/calendar-entry-dialog.tsx",
]
describe("overlay guard", () => {
  for (const file of OVERLAY_FILES) {
    it(`${file} has no hard-coded neutral or nested dark scope, borders from the popover token`, () => {
      const src = read(file)
      expect(src).not.toMatch(/(bg|border|text)-(neutral|zinc|gray|slate)-\d/)
      expect(src).not.toMatch(/dark:[a-z-:\[\]]*neutral/)
      expect(src).not.toMatch(/\sdark(["'`\s])/)
      // a floating surface never pairs bg-popover with the page border
      expect(src).not.toMatch(/bg-popover[^"'`]*border-border|border-border[^"'`]*bg-popover/)
    })
  }
})
