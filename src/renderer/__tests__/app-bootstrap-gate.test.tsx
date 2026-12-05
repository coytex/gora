/**
 * Server-runtime slice S10 acceptance: with a server target that is not
 * connected, AppContent renders the offline screen and NONE of the
 * profile-dependent bootstrap procedures are touched — no
 * projects.ensureHome, no chats.ensureMain, no providers.status, no diary /
 * Spaces queries. The tRPC module is replaced by a recording facade spy: every
 * `trpc.<path>.useQuery/useMutation/useSubscription` and every
 * `trpcClient.<path>.query/mutate/subscribe` is logged by procedure path.
 */
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { Provider as JotaiProvider } from "jotai"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const spy = vi.hoisted(() => ({
  hooks: [] as string[],
  client: [] as string[],
  queries: {} as Record<string, unknown>,
}))

vi.mock("../lib/trpc", () => {
  const terminalHooks = new Set(["useQuery", "useMutation", "useSubscription", "useInfiniteQuery", "useSuspenseQuery"])
  const terminalClient = new Set(["query", "mutate", "subscribe"])
  const anything = (): any =>
    new Proxy(() => Promise.resolve(undefined), { get: () => anything(), apply: () => Promise.resolve(undefined) })
  const hookProxy = (path: string[]): any =>
    new Proxy(() => {}, {
      get(_target, prop) {
        if (typeof prop !== "string") return undefined
        if (prop === "useUtils" || prop === "useContext") return () => anything()
        if (prop === "Provider") return ({ children }: { children: React.ReactNode }) => children
        if (terminalHooks.has(prop)) {
          return () => {
            const key = path.join(".")
            spy.hooks.push(key)
            if (prop === "useMutation") {
              return { mutate: () => {}, mutateAsync: async () => undefined, reset: () => {}, isPending: false, isError: false, error: null, data: undefined }
            }
            if (prop === "useSubscription") return undefined
            return spy.queries[key] ?? { data: undefined, isLoading: true, isError: false, error: null }
          }
        }
        return hookProxy([...path, prop])
      },
    })
  const clientProxy = (path: string[]): any =>
    new Proxy(() => {}, {
      get(_target, prop) {
        if (typeof prop !== "string") return undefined
        if (terminalClient.has(prop)) {
          return () => {
            spy.client.push(path.join("."))
            return prop === "subscribe" ? { unsubscribe: () => {} } : Promise.resolve(undefined)
          }
        }
        return clientProxy([...path, prop])
      },
    })
  return { trpc: hookProxy([]), trpcClient: clientProxy([]) }
})
vi.mock("../lib/runtime-resync", () => ({ useRuntimeCacheResync: () => {} }))
vi.mock("../features/agents/stores/profile-reset", () => ({ useResetStoresOnProfileChange: () => {} }))
vi.mock("../features/agents/atoms", async () => {
  const { atom } = await import("jotai")
  return { selectedProjectAtom: atom<unknown>(null), selectedAgentChatIdAtom: atom<string | null>(null), rootViewAtom: atom("dashboard") }
})
vi.mock("../features/agents/stores/sub-chat-store", () => ({
  useAgentSubChatStore: () => ({ setActiveSubChat: () => {}, addToOpenSubChats: () => {}, setChatId: () => {} }),
}))
vi.mock("../features/layout/agents-layout", () => ({ AgentsLayout: () => <div data-testid="agents-layout">AGENTS_LAYOUT</div> }))
vi.mock("../features/onboarding", () => ({ ConnectProvidersPage: () => <div>CONNECT_PROVIDERS</div> }))
vi.mock("../contexts/TRPCProvider", () => ({
  TRPCProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  getQueryClient: () => null,
}))
vi.mock("../contexts/WindowContext", () => ({
  WindowProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  getInitialWindowParams: () => ({}),
  getWindowId: () => "main",
}))
vi.mock("../lib/themes/theme-provider", () => ({ VSCodeThemeProvider: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock("../features/agents/hooks/use-provider-availability", () => ({
  useProviderAvailability: () => {
    spy.hooks.push("providers.status")
    return { data: { providers: { "claude-code": { available: true } }, customModel: null, openaiCompatible: [] }, isLoading: false }
  },
  useProviderStatusSubscription: () => {
    spy.hooks.push("providers.onChanged")
  },
}))
vi.mock("../features/agents/hooks/use-provider-credential-migration", () => ({
  useProviderCredentialMigration: () => ({ complete: true, error: null }),
}))
vi.mock("../features/project-orchestrator/hooks", () => ({ useProjectOrchestratorEvents: () => {} }))
vi.mock("../features/settings/models/use-models-config", () => ({ useModelsConfigSync: () => {} }))

import { AppContent } from "../App"
import { appStore } from "../lib/jotai-store"
import { selectedProjectAtom } from "../features/agents/atoms"
import { applyRuntimeTargetStatus, resetRuntimeTargetForTests, type RuntimeTargetStatus } from "../lib/runtime-target"

const project = { id: "home", name: "Home", path: "/tmp/home", gitRemoteUrl: null, gitProvider: null, gitOwner: null, gitRepo: null }

const local: RuntimeTargetStatus = {
  kind: "local", serverId: null, profileId: null, deviceId: null, baseUrl: null, sshHost: null,
  protocolVersion: 1, status: "local", lastError: null, tunnel: null, restartRequired: false, configured: { kind: "local" },
}
const serverTarget = (status: RuntimeTargetStatus["status"]): RuntimeTargetStatus => ({
  ...local, kind: "server", serverId: "srv", profileId: "prof", deviceId: "dev", baseUrl: "http://127.0.0.1:4820", sshHost: "gora.example",
  status, lastError: status === "offline" ? "connect ECONNREFUSED 127.0.0.1:4820" : null,
  configured: { kind: "server", serverId: "srv", profileId: "prof", deviceId: "dev", baseUrl: "http://127.0.0.1:4820", protocolVersion: 1 },
})

const BOOTSTRAP_PROCEDURES = ["projects.ensureHome", "chats.ensureMain", "projects.list", "providers.status", "providers.onChanged", "chats.list"]
const touchedBootstrap = () =>
  [...spy.hooks, ...spy.client].filter(
    (path) => BOOTSTRAP_PROCEDURES.includes(path) || path.startsWith("diary.") || path.startsWith("spaceLibrary.") || path.startsWith("documentChat."),
  )

function render() {
  return renderToStaticMarkup(
    <JotaiProvider store={appStore}>
      <AppContent />
    </JotaiProvider>,
  )
}

beforeEach(() => {
  spy.hooks.length = 0
  spy.client.length = 0
  spy.queries["projects.list"] = { data: [project], isLoading: false, isError: false, error: null }
  appStore.set(selectedProjectAtom, project)
  resetRuntimeTargetForTests()
})
afterEach(() => resetRuntimeTargetForTests())

describe("renderer bootstrap gate (server runtime)", () => {
  it.each(["offline", "connecting", "unauthenticated", "version-mismatch"] as const)(
    "server target %s at startup: offline screen, no ensureHome / ensureMain / provider / Spaces procedures",
    (status) => {
      applyRuntimeTargetStatus(serverTarget(status))
      const html = render()
      expect(html).toContain("data-server-offline-screen")
      expect(html).not.toContain("AGENTS_LAYOUT")
      expect(html).not.toContain("CONNECT_PROVIDERS")
      expect(touchedBootstrap()).toEqual([])
      // Only the desktop-local runtimeTarget.* procedures may be referenced (reconnect / work locally).
      expect(spy.hooks.every((path) => path.startsWith("runtimeTarget."))).toBe(true)
      expect(spy.client).toEqual([])
    },
  )

  it("offline screen names the reason and offers reconnect and a local switch, in Russian only", () => {
    applyRuntimeTargetStatus(serverTarget("offline"))
    const html = render()
    expect(html).toContain("Сервер недоступен")
    expect(html).not.toContain("The server is unreachable")
    expect(html).toContain("connect ECONNREFUSED 127.0.0.1:4820")
    expect(html).toContain("Переподключиться")
    expect(html).toContain("Работать локально")
    expect(html).not.toContain("Reconnect")
    expect(html).toContain("не создаёт локальный профиль")
    expect(html).not.toContain("does not bootstrap a local profile")
  })

  it("connected server target: the profile-dependent bootstrap runs (positive control)", () => {
    applyRuntimeTargetStatus(serverTarget("connected"))
    const html = render()
    expect(html).toContain("AGENTS_LAYOUT")
    expect(html).not.toContain("data-server-offline-screen")
    expect(spy.hooks).toContain("projects.ensureHome")
    expect(spy.hooks).toContain("projects.list")
    expect(spy.hooks).toContain("providers.status")
  })

  it("local runtime is never gated", () => {
    applyRuntimeTargetStatus(local)
    const html = render()
    expect(html).toContain("AGENTS_LAYOUT")
    expect(html).not.toContain("data-server-offline-screen")
    expect(spy.hooks).toContain("projects.ensureHome")
  })

  it("local profile fenced by a verified transfer (5.2): connect screen, no bootstrap procedure, nothing local created", () => {
    applyRuntimeTargetStatus({
      ...local,
      fence: { version: 1, transferId: "t-2026-10-16-0001", fencedAt: 1_792_000_000_000, reason: "verified profile transfer cutover" },
    })
    const html = render()
    expect(html).toContain("data-transferred-profile-screen")
    expect(html).toContain('data-testid="connect-form"')
    expect(html).not.toContain("AGENTS_LAYOUT")
    expect(html).not.toContain("CONNECT_PROVIDERS")
    expect(html).not.toContain("data-server-offline-screen")
    expect(html).toContain("t-2026-10-16-0001")
    expect(html).toContain("This profile was moved to the server")
    expect(touchedBootstrap()).toEqual([])
    expect(spy.hooks.every((path) => path.startsWith("runtimeTarget."))).toBe(true)
    expect(spy.client).toEqual([])
  })

  it("a dropped link after the first connection is a compact banner over the live app, not a cover", () => {
    for (const status of ["offline", "connecting"] as const) {
      resetRuntimeTargetForTests()
      applyRuntimeTargetStatus(serverTarget("connected"))
      applyRuntimeTargetStatus(serverTarget(status))
      const html = render()
      expect(html).toContain("AGENTS_LAYOUT")
      expect(html).toContain("data-server-link-banner")
      expect(html).toContain("Нет связи с сервером · переподключаюсь…")
      expect(html).not.toContain("data-server-offline-screen")
    }
  })

  it.each(["unauthenticated", "version-mismatch"] as const)("%s after the first connection still covers the app (needs the owner)", (status) => {
    applyRuntimeTargetStatus(serverTarget("connected"))
    applyRuntimeTargetStatus(serverTarget(status))
    const html = render()
    expect(html).toContain("AGENTS_LAYOUT")
    expect(html).toContain("data-server-offline-screen")
    expect(html).toContain('role="dialog"')
    expect(html).not.toContain("data-server-link-banner")
  })
})
