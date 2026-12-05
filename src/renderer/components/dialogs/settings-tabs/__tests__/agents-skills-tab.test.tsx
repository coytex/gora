/**
 * «Навыки и команды» without a DOM: the tab is server-rendered with tRPC
 * stubbed, and the install-from-link flow runs against stubbed dialogs and an
 * injected installer.
 */
import { renderToStaticMarkup } from "react-dom/server"
import { TooltipProvider } from "../../../ui/tooltip"
import { beforeEach, describe, expect, it, vi } from "vitest"

type Asked = { title?: unknown; description?: unknown; validate?: (value: string) => string | null }
const dialogs = vi.hoisted(() => ({ answers: [] as Array<string | boolean | null>, asked: [] as Asked[] }))

vi.mock("../../../../lib/trpc", () => {
  // Every query is empty and no mutation runs while rendering.
  const node: unknown = new Proxy({}, {
    get: (_target, key) =>
      key === "useQuery" ? () => ({ data: undefined, isLoading: false, refetch: async () => ({}) })
      : key === "useMutation" ? () => ({ mutate: () => {}, mutateAsync: async () => ({}), isPending: false })
      : key === "useUtils" ? () => node
      : node,
  })
  return { trpc: node }
})
vi.mock("../../../../lib/runtime-target", () => ({ useRuntimeTarget: () => ({ target: { kind: "local", status: "local" } }) }))
// The real atoms module reads window storage at import time.
vi.mock("../../../../features/agents/atoms", async () => {
  const { atom } = await import("jotai")
  return { selectedProjectAtom: atom(null), settingsSkillsSidebarWidthAtom: atom(240) }
})
vi.mock("../../../chat-markdown-renderer", () => ({ ChatMarkdownRenderer: () => null }))
vi.mock("../../../ui/confirm-dialog", () => {
  const answer = async (options: Asked) => {
    dialogs.asked.push(options)
    return dialogs.answers.shift() ?? null
  }
  return { promptDialog: answer, confirmDialog: answer }
})

import { AgentsSkillsTab, installSkillFromLink, isSkillLink } from "../agents-skills-tab"
import { parseSkillSource } from "../../../../../main/lib/agent-skills/install-skill"

const ACCEPTED = [
  "https://github.com/o/r",
  "https://github.com/o/r/",
  "https://github.com/o/r.git",
  "http://www.github.com/o/r",
  "github.com/anthropics/skills",
  " https://github.com/o/r/tree/main/skills/pdf ",
  "https://github.com/o/r/tree/v1.2/skills/pdf/",
  "https://github.com/o/r/blob/main/skills/pdf/SKILL.md",
  "https://github.com/o/r/blob/main/SKILL.md",
  "https://raw.githubusercontent.com/o/r/main/SKILL.md",
  "https://raw.githubusercontent.com/o/r/refs/heads/main/skills/pdf/SKILL.md",
  "o/r",
  "o/r/",
  "anthropics/skills.git",
]
const REFUSED = [
  "https://gitlab.com/o/r",
  "pdf",
  "o/r/pdf",
  "https://github.com/o",
  "https://github.com/o/r/blob/main/README.md",
  "https://github.com/o/r/issues/1",
  "https://github.com/o/r/tree/main/skills%2F..%2F..%2Fx",
  "https://raw.githubusercontent.com/o/r/main/README.md",
  "ftp://github.com/o/r",
  "-o/r",
]

beforeEach(() => {
  dialogs.answers = []
  dialogs.asked = []
})

describe("skills tab: install from a link", () => {
  it("offers «Установить по ссылке» under the list; Superpowers shows only once it is installed", () => {
    const html = renderToStaticMarkup(<TooltipProvider><AgentsSkillsTab embedded /></TooltipProvider>)
    const footer = html.slice(html.indexOf("settings-collection-footer"))
    expect(footer).toMatch(/<button[^>]*>Установить по ссылке<\/button>/)
    expect(footer).not.toContain("Superpowers")
  })

  it("asks for a GitHub link or owner/repo and does nothing when cancelled", async () => {
    const install = vi.fn()
    expect(await installSkillFromLink(install)).toBeNull()
    expect(install).not.toHaveBeenCalled()
    const validate = dialogs.asked[0]!.validate!
    for (const link of ACCEPTED) expect(validate(link), link).toBeNull()
    for (const link of REFUSED) expect(validate(link), link).toBeTruthy()
  })

  it("accepts exactly the links the installer parses", () => {
    const parses = (link: string) => {
      try {
        parseSkillSource(link)
        return true
      } catch {
        return false
      }
    }
    for (const link of ACCEPTED) expect([isSkillLink(link), parses(link)], link).toEqual([true, true])
    for (const link of REFUSED) expect([isSkillLink(link), parses(link)], link).toEqual([false, false])
  })

  it("asks which skill to install, confirms the replacement, then installs it", async () => {
    const install = vi.fn()
      .mockResolvedValueOnce({ status: "choose", candidates: [{ name: "pdf", description: "PDF", path: "skills/pdf" }, { name: "docx", description: "Word", path: "skills/docx" }] })
      .mockResolvedValueOnce({ status: "exists", name: "docx", path: "/home/owner/.claude/skills/docx" })
      .mockResolvedValueOnce({ status: "installed", name: "docx", description: "Word", path: "/home/owner/.claude/skills/docx", files: 3, scripts: [] })
    dialogs.answers = ["https://github.com/o/skills", "docx", true]

    expect(await installSkillFromLink(install)).toMatchObject({ status: "installed", name: "docx" })
    expect(install.mock.calls.map(([input]) => input)).toEqual([
      { url: "https://github.com/o/skills" },
      { url: "https://github.com/o/skills", name: "docx" },
      { url: "https://github.com/o/skills", name: "docx", replace: true },
    ])
    expect(dialogs.asked[1]!.description).toContain("pdf, docx")
    expect(dialogs.asked[1]!.validate!("xlsx")).toBeTruthy()
    expect(dialogs.asked[2]!.title).toBe("Заменить навык «docx»?")
  })

  it("leaves an installed skill alone when the replacement is declined", async () => {
    const install = vi.fn().mockResolvedValueOnce({ status: "exists", name: "pdf", path: "/home/owner/.claude/skills/pdf" })
    dialogs.answers = ["o/r", false]
    expect(await installSkillFromLink(install)).toBeNull()
    expect(install).toHaveBeenCalledTimes(1)
  })
})
