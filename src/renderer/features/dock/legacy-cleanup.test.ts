import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { describe, expect, it } from "vitest"

// Rule 14 and stage 3: the dock state changes only through useDock(). The old open atoms, the display modes and
// the panels they drove are gone, so no forgotten setter can toggle a panel on its own again. Source-level guard.
const renderer = resolve(__dirname, "../..")

function sources(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) {
      if (name !== "node_modules" && name !== "__tests__") out.push(...sources(path))
    } else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) {
      out.push(path)
    }
  }
  return out
}

const files = sources(renderer).map((path) => ({ path: relative(renderer, path), text: readFileSync(path, "utf8") }))

const REMOVED_ATOMS = [
  "diffViewDisplayModeAtom",
  "fileViewerDisplayModeAtom",
  "terminalDisplayModeAtom",
  "diffSidebarOpenAtomFamily",
  "fileViewerOpenAtomFamily",
  "planSidebarOpenAtomFamily",
  "agentsDiffSidebarOpenAtom",
  "agentsPreviewSidebarOpenAtom",
  "agentsPreviewSidebarWidthAtom",
  "detailsSidebarOpenAtom",
  "detailsSidebarTabAtom",
  "terminalSidebarOpenAtomFamily",
  "terminalSidebarOpenAtom",
  "backgroundTasksOpenAtom",
  "backgroundTasksExpandedAtom",
  "expandedWidgetAtomFamily",
  "focusedSectionAtom",
  "unifiedSidebarEnabledAtom",
  "widgetVisibilityAtomFamily",
  "widgetOrderAtomFamily",
]

const REMOVED_FILES = [
  "features/details-sidebar/widget-settings-popup.tsx",
  "features/details-sidebar/details-sidebar.tsx",
  "features/agents/main/diff-sidebar.tsx",
  "features/changes/components/diff-center-peek-dialog/diff-center-peek-dialog.tsx",
  "features/changes/components/diff-full-page-view/diff-full-page-view.tsx",
  "features/changes/components/diff-sidebar-header/diff-view-mode-switcher.tsx",
  "features/file-viewer/components/file-viewer-sidebar.tsx",
  "features/terminal/terminal-sidebar.tsx",
  "features/background-tasks/background-tasks-sidebar.tsx",
  // The bottom dock and the header task chips gave way to the right dock's sections and the background-tasks pill
  "features/dock/bottom-dock.tsx",
  "features/project-orchestrator/task-counter-chips.tsx",
  "features/agents/ui/agent-plan-sidebar.tsx",
]

describe("stage 3 cleanup", () => {
  it("no source defines or uses the old open atoms and display modes", () => {
    const hits = files.flatMap(({ path, text }) =>
      REMOVED_ATOMS.filter((name) => new RegExp(`\\b${name}\\b`).test(text)).map((name) => `${path}: ${name}`),
    )
    expect(hits).toEqual([])
  })

  it("the center-peek and full-page modes are gone", () => {
    const hits = files.filter(({ text }) => /["'](center-peek|full-page)["']/.test(text)).map(({ path }) => path)
    expect(hits).toEqual([])
  })

  it("the old panels and their mode switches are deleted", () => {
    expect(REMOVED_FILES.filter((path) => existsSync(join(renderer, path)))).toEqual([])
  })
})
