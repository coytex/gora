import { describe, expect, it, vi } from "vitest"
import { createHubProjectToolHandler, HUB_PROJECT_TOOL_DESCRIPTION, hubProjectToolShape, type HubProjectToolDependencies } from "../../life/hub-project-tools"

type MirrorFn = (input: { path: string; name?: string }) => Promise<Record<string, unknown>>
function setup(mirror: ReturnType<typeof vi.fn<MirrorFn>> = vi.fn<MirrorFn>(async (input) => ({ ok: true, pendingApproval: true, requestId: "req-1", macRoot: input.path }))) {
  const deps: HubProjectToolDependencies = {
    isHub: vi.fn(async (id: string) => id === "hub"),
    projects: vi.fn(async () => [{ id: "real", name: "App", path: "/srv/app", projectChatId: "chat", macRoot: "/Users/me/App" }]),
    providers: vi.fn(async () => ({})), activities: vi.fn(async () => ({})),
    ensure: vi.fn(async () => "chat"), run: vi.fn(async () => ({ ok: true })),
    createProject: vi.fn(async () => ({ ok: true })),
    mirrorMacFolder: mirror,
  }
  return { deps, mirror, run: createHubProjectToolHandler("hub", deps) }
}
const body = (result: Awaited<ReturnType<ReturnType<typeof createHubProjectToolHandler>>>) => JSON.parse(result.content[0].text)

describe("project_manager mirror_mac_folder", () => {
  it("raises the owner's request for a Mac folder and does nothing else: no project, no task, no copy", async () => {
    const { deps, mirror, run } = setup()
    const result = await run({ action: "mirror_mac_folder", path: "/Users/me/CyberStrikeAI", name: "Cyber" })
    expect(body(result)).toMatchObject({ ok: true, pendingApproval: true, requestId: "req-1" })
    expect(mirror).toHaveBeenCalledWith({ path: "/Users/me/CyberStrikeAI", name: "Cyber" }, { chatId: "hub" })
    expect(deps.createProject).not.toHaveBeenCalled()
    expect(deps.ensure).not.toHaveBeenCalled()
    expect(deps.run).not.toHaveBeenCalled()
  })

  it("needs a path and only works from the Hub", async () => {
    const { mirror, run, deps } = setup()
    expect((await run({ action: "mirror_mac_folder" })).isError).toBe(true)
    expect((await run({ action: "mirror_mac_folder", path: "  " })).isError).toBe(true)
    expect((await createHubProjectToolHandler("workspace-chat", deps)({ action: "mirror_mac_folder", path: "/Users/me/App" })).isError).toBe(true)
    expect(mirror).not.toHaveBeenCalled()
  })

  it("a refusal of the service reaches the model as it is", async () => {
    const { run } = setup(vi.fn<MirrorFn>(async () => ({ ok: false, error: "System folders of the Mac cannot be mirrored." })))
    expect(body(await run({ action: "mirror_mac_folder", path: "/System/Library/x" }))).toMatchObject({ ok: false, error: expect.stringContaining("System folders") })
  })

  it("the project list tells which project is a copy of which Mac folder", async () => {
    const { run } = setup()
    expect(body(await run({ action: "projects" })).projects[0]).toMatchObject({ id: "real", macRoot: "/Users/me/App" })
  })

  it("the tool description tells the model this is the way to work on a Mac folder, and no longer forbids it flatly", () => {
    expect(HUB_PROJECT_TOOL_DESCRIPTION).toContain("mirror_mac_folder")
    expect(HUB_PROJECT_TOOL_DESCRIPTION).toContain("approval card")
    expect(HUB_PROJECT_TOOL_DESCRIPTION).not.toMatch(/never to register arbitrary existing folders\./)
    expect(hubProjectToolShape.action.options).toContain("mirror_mac_folder")
  })
})
