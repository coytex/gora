import { describe, expect, it } from "vitest"
import { readFileSync } from "fs"
import { resolve } from "path"

function source(relativePath: string): string {
  return readFileSync(resolve(process.cwd(), relativePath), "utf8")
}

describe("Release 0 existing code-path smoke", () => {
  const routerIndex = source("src/main/lib/trpc/routers/index.ts")

  it("keeps existing boards read paths registered", () => {
    const boards = source("src/main/lib/trpc/routers/boards.ts")
    expect(boards).toMatch(/export const boardsRouter = createBoardsRouter\(\)/)
    expect(boards).toMatch(/list:\s*publicProcedure\.query/)
    expect(boards).toMatch(/get:\s*publicProcedure/)
    expect(routerIndex).toMatch(/import \{ boardsRouter \} from "\.\/boards"/)
    expect(routerIndex).toMatch(/boards:\s*boardsRouter/)
  })

  it("keeps workspace chat filtering and registration intact", () => {
    const chats = source("src/main/lib/trpc/routers/chats.ts")
    expect(chats).toMatch(/const CHAT_KIND_WORKSPACE = "workspace"/)
    expect(chats).toMatch(/list:\s*publicProcedure/)
    expect(chats).toMatch(/eq\(chats\.kind, CHAT_KIND_WORKSPACE\)/)
    expect(routerIndex).toMatch(/import \{ chatsRouter \} from "\.\/chats"/)
    expect(routerIndex).toMatch(/chats:\s*chatsRouter/)
  })

  it("keeps Claude, ACP, and Codex routers exported and registered", () => {
    const registrations = [
      {
        path: "src/main/lib/trpc/routers/claude.ts",
        exportName: "claudeRouter",
        routeName: "claude",
      },
      {
        path: "src/main/lib/trpc/routers/acp-engine.ts",
        exportName: "acpEngineRouter",
        routeName: "acpEngine",
      },
      {
        path: "src/main/lib/trpc/routers/codex.ts",
        exportName: "codexRouter",
        routeName: "codex",
      },
    ]

    for (const registration of registrations) {
      expect(source(registration.path)).toMatch(
        new RegExp(`export const ${registration.exportName} = router\\(\\{`),
      )
      expect(routerIndex).toMatch(
        new RegExp(`${registration.routeName}:\\s*${registration.exportName}`),
      )
    }
  })
})
