/**
 * Server-runtime slice S17 acceptance (task 3.5): Settings → Server.
 *
 * There is no DOM in the renderer's vitest setup, so the tab is exercised
 * through its two halves: the controller (the exact object the tab subscribes
 * to) is driven with a fake `RuntimeTabApi`, and `ServerRuntimeTabView` — the
 * pure view the tab renders — is server-rendered from the controller's
 * snapshots. That covers: connect called with the form values, the "restart
 * required" prompt, devices rendering, revoke only after the confirmation
 * step, provider status that follows the active target, and honest storage
 * state.
 */
import { renderToStaticMarkup } from "react-dom/server"
import { TooltipProvider } from "../../../ui/tooltip"
import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("../../../../lib/trpc", () => ({
  // Nested routers (trpc.pairing.issue) resolve to the same hook stubs.
  trpc: (() => { const hooks: Record<string, unknown> = { useQuery: () => ({}), useMutation: () => ({}), useUtils: () => ({}) }; const node: unknown = new Proxy({}, { get: (_t, key) => hooks[key as string] ?? node }); return node })(),
  trpcClient: {},
}))

// The real atoms module reads localStorage at import time.
vi.mock("../../../../lib/atoms", async () => {
  const { atom } = await import("jotai")
  return { agentsSettingsDialogActiveTabAtom: atom("preferences") }
})

import {
  getRuntimeTarget,
  resetRuntimeTargetForTests,
  type RuntimeTargetStatus,
} from "../../../../lib/runtime-target"
import { providerStatusSource } from "../../../../features/agents/hooks/use-provider-availability"
import type { ProviderAvailabilitySnapshot } from "../../../../../shared/provider-policy"
import {
  createRuntimeTabApi,
  ServerRuntimeTabView,
  type ProviderSectionData,
  type ServerRuntimeTabViewProps,
} from "../agents-server-runtime-tab"
import {
  buildConnectInput,
  createRuntimeTabController,
  EMPTY_FORM,
  type RuntimeTabApi,
  type RuntimeTabController,
} from "../server-runtime-controller"

// ── fixtures ────────────────────────────────────────────────────────────────

const base: RuntimeTargetStatus = {
  kind: "local",
  serverId: null,
  profileId: null,
  deviceId: null,
  baseUrl: null,
  sshHost: null,
  protocolVersion: 1,
  status: "local",
  lastError: null,
  tunnel: null,
  restartRequired: false,
  configured: { kind: "local" },
}
const serverConfig = {
  kind: "server" as const,
  serverId: "srv-1",
  profileId: "prof-1",
  deviceId: "dev-1",
  baseUrl: "http://127.0.0.1:4820",
  protocolVersion: 1,
  sshHost: "gora.example.com",
}
const local = base
const localPendingServer: RuntimeTargetStatus = { ...base, restartRequired: true, configured: serverConfig }
const server = (status: RuntimeTargetStatus["status"], extra: Partial<RuntimeTargetStatus> = {}): RuntimeTargetStatus => ({
  ...base,
  kind: "server",
  serverId: "srv-1",
  profileId: "prof-1",
  deviceId: "dev-1",
  baseUrl: "http://127.0.0.1:54321",
  sshHost: "gora.example.com",
  status,
  configured: serverConfig,
  tunnel: { status: "up", localPort: 54321, pid: 99, since: 1 },
  ...extra,
})

const snapshot = (
  providers: Array<[string, boolean, "cli" | "settings" | "oauth" | null, string | null]>,
): ProviderAvailabilitySnapshot =>
  ({
    revision: 1,
    canonicalDefault: "cursor",
    availableProviderIds: [],
    customModel: null,
    providers: Object.fromEntries(
      providers.map(([id, available, credentialSource, reason]) => [
        id,
        { id, label: id, configured: available, available, credentialSource, reason, detail: null },
      ]),
    ),
  }) as unknown as ProviderAvailabilitySnapshot

const noProviders: ProviderSectionData = { state: "loading", snapshot: null, error: null }

function fakeApi(overrides: Partial<RuntimeTabApi> = {}) {
  const api = {
    connect: vi.fn(async () => ({
      restartRequired: true,
      target: { kind: "server", serverId: "srv-1", profileId: "prof-1", deviceId: "dev-1", sshHost: "gora.example.com" },
    })),
    disconnect: vi.fn(async () => ({})),
    reconnect: vi.fn(async () => ({})),
    restart: vi.fn(async () => ({ ok: true })),
    listDevices: vi.fn(async (): Promise<unknown> => []),
    revokeDevice: vi.fn(async (deviceId: string): Promise<unknown> => ({ deviceId, revoked: true, alreadyRevoked: false, self: false })),
    ...overrides,
  }
  return api satisfies RuntimeTabApi
}

function view(
  controller: RuntimeTabController,
  target: RuntimeTargetStatus | null,
  extra: Partial<ServerRuntimeTabViewProps> = {},
): string {
  return renderToStaticMarkup(
    <TooltipProvider>
      <ServerRuntimeTabView
        target={target}
        state={controller.getState()}
        actions={controller}
        providers={noProviders}
        providerSource={providerStatusSource(target)}
        unavailableProcedures={null}
        {...extra}
      />
    </TooltipProvider>,
  )
}

/** Visible text: tags dropped, entities decoded, whitespace collapsed. */
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")

const section = (html: string, name: string) => {
  const start = html.indexOf(`data-section="${name}"`)
  expect(start).toBeGreaterThan(-1)
  const next = html.indexOf("data-section=", start + 10)
  return html.slice(start, next === -1 ? undefined : next)
}

afterEach(() => {
  resetRuntimeTargetForTests()
})

// ── connection ──────────────────────────────────────────────────────────────

describe("Settings → Server: connection", () => {
  it("calls runtimeTarget.connect with the form values and shows the restart prompt", async () => {
    const api = fakeApi()
    const controller = createRuntimeTabController(api)

    // The form explains where the one-time code comes from and shows the defaults.
    const before = view(controller, local)
    expect(before).toContain('data-testid="connect-form"')
    expect(text(before)).toContain("/srv/gora/profile/bootstrap-code")
    expect(before).toContain('placeholder="gora-tunnel"')
    expect(before).toContain('placeholder="~/.ssh/gora_server_tunnel_ed25519"')
    expect(before).not.toContain('data-testid="restart-required"')

    controller.setField("sshHost", "  gora.example.com ")
    controller.setField("sshUser", "alice-tunnel")
    controller.setField("identityFile", "/Users/me/.ssh/gora_key")
    controller.setField("sshPort", "2222")
    controller.setField("bootstrapCode", "ABCD-1234-EFGH")
    controller.setField("deviceLabel", "Work MacBook")

    await expect(controller.submitConnect()).resolves.toBe(true)

    expect(api.connect).toHaveBeenCalledTimes(1)
    expect(api.connect).toHaveBeenCalledWith({
      sshHost: "gora.example.com",
      sshUser: "alice-tunnel",
      identityFile: "/Users/me/.ssh/gora_key",
      sshPort: 2222,
      bootstrapCode: "ABCD-1234-EFGH",
      deviceLabel: "Work MacBook",
    })

    // The single-use code is dropped from state; the form is replaced by the prompt.
    const state = controller.getState()
    expect(state.form.bootstrapCode).toBe("")
    expect(JSON.stringify(state)).not.toContain("ABCD-1234-EFGH")
    expect(state.connect.outcome).toMatchObject({ restartRequired: true, serverId: "srv-1", sshHost: "gora.example.com" })

    // Before the main process' status update arrives, the connect result alone shows the prompt.
    const afterResult = view(controller, local)
    expect(afterResult).toContain('data-testid="restart-required"')
    expect(text(afterResult)).toContain("Перезапустить сейчас")
    expect(afterResult).not.toContain('data-testid="connect-form"')

    // And with the status the main process publishes (restartRequired + configured server).
    const afterStatus = view(controller, localPendingServer)
    expect(afterStatus).toContain('data-testid="restart-required"')
    expect(text(afterStatus)).toContain("Сервер сохранён. Перезапустите Gora, чтобы переключиться на него; до перезапуска всё продолжает работать на этом Mac.")
    expect(text(afterStatus)).toContain("Сервер: srv-1 (gora.example.com)")
  })

  it("omits empty optional fields so the main process applies its defaults", async () => {
    const api = fakeApi()
    const controller = createRuntimeTabController(api)
    controller.setField("sshHost", "gora.example.com")
    controller.setField("bootstrapCode", "CODE")
    await controller.submitConnect()
    expect(api.connect).toHaveBeenCalledWith({ sshHost: "gora.example.com", bootstrapCode: "CODE" })
  })

  it("validates before calling the server and surfaces request failures", async () => {
    const api = fakeApi()
    const controller = createRuntimeTabController(api)

    await expect(controller.submitConnect()).resolves.toBe(false)
    expect(text(view(controller, local))).toContain("Укажите SSH-хост сервера.")

    controller.setField("sshHost", "gora.example.com")
    await controller.submitConnect()
    expect(text(view(controller, local))).toContain("Введите одноразовый код подключения.")

    controller.setField("bootstrapCode", "CODE")
    controller.setField("sshPort", "70000")
    await controller.submitConnect()
    expect(text(view(controller, local))).toContain("SSH-порт — число от 1 до 65535.")

    controller.setField("sshPort", "")
    controller.setField("identityFile", "~/.ssh/other")
    await controller.submitConnect()
    expect(text(view(controller, local))).toContain("Пусто — ключ по умолчанию. Свой путь должен быть абсолютным: «~» не раскрывается.")
    expect(api.connect).not.toHaveBeenCalled()

    const failing = fakeApi({
      connect: vi.fn(async () => {
        throw new Error('The "sync" database mode is active. Switch the Server Database setting back to local')
      }),
    })
    const failed = createRuntimeTabController(failing)
    failed.setField("sshHost", "gora.example.com")
    failed.setField("bootstrapCode", "CODE")
    await expect(failed.submitConnect()).resolves.toBe(false)
    expect(text(view(failed, local))).toContain('The "sync" database mode is active')
    // The code stays so the owner can retry after fixing the cause.
    expect(failed.getState().form.bootstrapCode).toBe("CODE")
  })

  it("shows the active server, tunnel and status; reconnect/disconnect need a confirmation", async () => {
    const api = fakeApi()
    const controller = createRuntimeTabController(api)
    const target = server("connected")

    const html = view(controller, target)
    const t = text(html)
    expect(t).toContain("Подключено")
    expect(t).toContain("Сервер: srv-1")
    expect(t).toContain("prof-1")
    expect(t).toContain("работает (127.0.0.1:54321)")
    expect(html).not.toContain('data-testid="connect-form"')

    controller.askDisconnect()
    expect(view(controller, target)).toContain('data-testid="disconnect-confirm"')
    expect(api.disconnect).not.toHaveBeenCalled()
    controller.cancelDisconnect()
    expect(view(controller, target)).not.toContain('data-testid="disconnect-confirm"')

    await controller.reconnect()
    expect(api.reconnect).toHaveBeenCalledTimes(1)

    controller.askDisconnect()
    await controller.disconnect()
    expect(api.disconnect).toHaveBeenCalledTimes(1)

    // The main process then reports: still on the server, restart goes back to local.
    const afterDisconnect = server("connected", { restartRequired: true, configured: { kind: "local" } })
    const prompt = view(controller, afterDisconnect)
    expect(text(prompt)).toContain("Сервер отключён. Перезапустите Gora, чтобы вернуться к локальному профилю на этом Mac.")
    expect(prompt).not.toContain("Отключиться…")

    await controller.restart()
    expect(api.restart).toHaveBeenCalledTimes(1)
  })

  it("reports every non-connected status honestly", () => {
    const controller = createRuntimeTabController(fakeApi())
    expect(text(view(controller, server("offline", { lastError: "connect ECONNREFUSED" })))).toContain(
      "Сервер недоступен",
    )
    expect(text(view(controller, server("unauthenticated")))).toContain("Это устройство не принято сервером")
    expect(text(view(controller, server("version-mismatch")))).toContain("другой версии протокола")
    expect(text(view(controller, server("offline", { lastError: "connect ECONNREFUSED" })))).toContain("connect ECONNREFUSED")
  })

  it("lets the owner forget a saved-but-not-active server", async () => {
    const api = fakeApi()
    const controller = createRuntimeTabController(api)
    const html = view(controller, localPendingServer)
    expect(text(html)).toContain("Забыть сервер…")
    expect(html).not.toContain('data-testid="connect-form"')
    controller.askDisconnect()
    await controller.disconnect()
    expect(api.disconnect).toHaveBeenCalledTimes(1)
  })
})

// ── devices ─────────────────────────────────────────────────────────────────

describe("Settings → Server: devices", () => {
  const devices = [
    { id: "dev-1", label: "Work MacBook", platform: "darwin", createdAt: 1_700_000_000_000, lastSeenAt: 1_700_000_500_000, revokedAt: null, current: true },
    { id: "dev-2", label: "Home iMac", platform: "darwin", createdAt: 1_690_000_000_000, lastSeenAt: null, revokedAt: null, current: false },
    { id: "dev-3", label: "Old laptop", platform: "linux", createdAt: 1_600_000_000_000, lastSeenAt: 1_600_000_100_000, revokedAt: 1_650_000_000_000, current: false },
  ]
  const target = server("connected")

  it("lists devices with label, platform, last seen and the current marker", async () => {
    const api = fakeApi({ listDevices: vi.fn(async () => devices) })
    const controller = createRuntimeTabController(api)
    await controller.refreshDevices()

    const html = section(view(controller, target), "devices")
    const t = text(html)
    expect(t).toContain("Work MacBook")
    expect(t).toContain("Home iMac")
    expect(t).toContain("Old laptop")
    expect(t).toContain("darwin")
    expect(t).toContain("linux")
    expect(t).toContain("это устройство")
    expect(t).toContain("отозвано")
    expect(t).toContain("Последняя активность: никогда")
    // Only the live devices can be revoked (an icon button named «Отозвать…»); the current-device chip belongs to dev-1 only.
    expect((html.match(/aria-label="Отозвать…"/g) ?? []).length).toBe(2)
    expect(html.indexOf("Work MacBook")).toBeLessThan(html.indexOf("Old laptop"))
  })

  it("does not list devices (and does not ask) when Gora runs locally", () => {
    const controller = createRuntimeTabController(fakeApi())
    const t = text(section(view(controller, local), "devices"))
    expect(t).toContain("Список устройств доступен, когда Gora работает на сервере и подключён к нему.")
    expect(t).not.toContain("Revoke…")
  })

  it("revokes only after the confirmation step", async () => {
    const api = fakeApi({ listDevices: vi.fn(async () => devices) })
    const controller = createRuntimeTabController(api)
    await controller.refreshDevices()

    // Nothing pending: confirm is a no-op.
    await expect(controller.confirmRevoke()).resolves.toBe(false)
    expect(api.revokeDevice).not.toHaveBeenCalled()

    controller.askRevoke("dev-2")
    const confirming = view(controller, target)
    expect(confirming).toContain('data-testid="revoke-confirm"')
    expect(text(confirming)).toContain("Отозвать «Home iMac»?")
    expect(text(confirming)).toContain("Устройство сразу потеряет доступ к серверу.")
    expect(api.revokeDevice).not.toHaveBeenCalled()

    // Cancel leaves everything untouched.
    controller.cancelRevoke()
    expect(view(controller, target)).not.toContain('data-testid="revoke-confirm"')
    expect(api.revokeDevice).not.toHaveBeenCalled()

    controller.askRevoke("dev-2")
    await expect(controller.confirmRevoke()).resolves.toBe(true)
    expect(api.revokeDevice).toHaveBeenCalledTimes(1)
    expect(api.revokeDevice).toHaveBeenCalledWith("dev-2")
    // The list is reloaded from the server afterwards.
    expect(api.listDevices).toHaveBeenCalledTimes(2)
    expect(view(controller, target)).not.toContain('data-testid="revoke-confirm"')
  })

  it("warns before this Mac revokes itself and marks the row instead of reloading", async () => {
    const api = fakeApi({
      listDevices: vi.fn(async () => devices),
      revokeDevice: vi.fn(async (deviceId: string) => ({ deviceId, revoked: true, alreadyRevoked: false, self: true })),
    })
    const controller = createRuntimeTabController(api)
    await controller.refreshDevices()
    controller.askRevoke("dev-1")
    expect(text(view(controller, target))).toContain("Это устройство: после отзыва связь с сервером прервётся, понадобится новый код подключения.")

    await controller.confirmRevoke()
    expect(api.revokeDevice).toHaveBeenCalledWith("dev-1")
    expect(api.listDevices).toHaveBeenCalledTimes(1)
    expect(controller.getState().devices.items.find((d) => d.id === "dev-1")?.revokedAt).not.toBeNull()
  })

  it("keeps the confirmation open with the error when revoking fails", async () => {
    const api = fakeApi({
      listDevices: vi.fn(async () => devices),
      revokeDevice: vi.fn(async () => {
        throw new Error("Unknown device")
      }),
    })
    const controller = createRuntimeTabController(api)
    await controller.refreshDevices()
    controller.askRevoke("dev-2")
    await expect(controller.confirmRevoke()).resolves.toBe(false)
    const html = view(controller, target)
    expect(html).toContain('data-testid="revoke-confirm"')
    expect(text(html)).toContain("Unknown device")
  })

  it("survives a malformed device list and a failing request", async () => {
    const controller = createRuntimeTabController(fakeApi({ listDevices: vi.fn(async () => [null, { nope: 1 }, { id: "" }]) }))
    await controller.refreshDevices()
    expect(controller.getState().devices).toMatchObject({ status: "ready", items: [] })
    expect(text(view(controller, target))).toContain("Устройств нет.")

    const failing = createRuntimeTabController(
      fakeApi({
        listDevices: vi.fn(async () => {
          throw new Error("SERVER_OFFLINE")
        }),
      }),
    )
    await failing.refreshDevices()
    expect(text(view(failing, target))).toContain("SERVER_OFFLINE")
  })
})

// ── providers ───────────────────────────────────────────────────────────────

describe("Settings → Server: agents & providers", () => {
  const controller = createRuntimeTabController(fakeApi())
  const mixed = snapshot([
    ["claude-code", true, "cli", null],
    ["cursor", false, null, "not-configured"],
    ["codex", true, "settings", null],
  ])

  it("classifies the status source from the active target", () => {
    expect(providerStatusSource(null)).toEqual({ kind: "local" })
    expect(providerStatusSource(local)).toEqual({ kind: "local" })
    expect(providerStatusSource(localPendingServer)).toEqual({ kind: "local" })
    expect(providerStatusSource(server("connected"))).toEqual({
      kind: "server",
      serverId: "srv-1",
      profileId: "prof-1",
      connected: true,
    })
    expect(providerStatusSource(server("offline"))).toMatchObject({ kind: "server", connected: false })
  })

  it("local runtime: labelled as this Mac's check", () => {
    const html = section(
      view(controller, local, { providers: { state: "ready", snapshot: mixed, error: null } }),
      "providers",
    )
    expect(html).toContain('data-source="local"')
    expect(text(html)).toContain("Статус проверяется на этом Mac (локальный режим). После переключения на сервер его заменит статус сервера.")
    expect(text(html)).toContain("через CLI этого Mac")
    expect(text(html)).not.toContain("server's CLI")
  })

  it("server runtime: status comes from the server, never a Mac CLI", () => {
    const target = server("connected")
    const html = section(
      view(controller, target, {
        providers: { state: "ready", snapshot: mixed, error: null },
        unavailableProcedures: ["projects.openFolder"],
      }),
      "providers",
    )
    expect(html).toContain('data-source="server"')
    const t = text(html)
    expect(t).toContain("Статус приходит с сервера (providers.status). CLI, установленные на этом Mac, не считаются: агенты работают на сервере.")
    expect(t).toContain("Статус приходит с сервера (providers.status). CLI, установленные на этом Mac, не считаются: агенты работают на сервере.")
    expect(t).toContain("через CLI сервера")
    expect(t).not.toContain("this Mac's CLI")
    expect(t).toContain("cursor")
    expect(t).toContain("не подключён")
    expect(t).toContain("projects.openFolder")
  })

  it("server offline: no provider values at all, and no fallback to this Mac", () => {
    const html = section(
      view(controller, server("offline"), { providers: { state: "blocked", snapshot: null, error: null } }),
      "providers",
    )
    expect(html).not.toContain("provider-rows")
    expect(text(html)).toContain("Сервер недоступен, поэтому статус провайдеров неизвестен. Gora не подставляет проверку этого Mac вместо сервера.")
    expect(text(html)).toContain("Сервер недоступен, поэтому статус провайдеров неизвестен. Gora не подставляет проверку этого Mac вместо сервера.")
    expect(text(html)).not.toContain("через CLI этого Mac")
  })

  it("reports a failed status request instead of an empty list", () => {
    const html = section(
      view(controller, server("connected"), { providers: { state: "error", snapshot: null, error: "SERVER_OFFLINE" } }),
      "providers",
    )
    expect(text(html)).toContain("Не удалось получить статус провайдеров: SERVER_OFFLINE")
  })
})

// ── storage ─────────────────────────────────────────────────────────────────

describe("Settings → Server: storage", () => {
  const controller = createRuntimeTabController(fakeApi())

  it("shows server roots without inventing an ordinary or private mount status", () => {
    const html = view(controller, server("connected"))
    const storage = section(html, "storage")
    const t = text(storage)
    expect(t).toContain("/srv/gora/files/workspaces")
    expect(t).toContain("/srv/gora/files/library")
    expect(t).toContain("SQLite на сервере")
    expect(t).toContain("отдельное подключение")
    expect(t).toContain("Диск «Gora» в Finder подключается выше, в разделе «Диск в Finder».")
    // No fake mount state: no mounted / connected badge for the volume.
    expect(storage).not.toMatch(/data-testid="finder-status"[^>]*>[^<]*(mounted|смонтирован|Подключено)/i)
  })

  it("local runtime has no server roots", () => {
    const t = text(section(view(controller, local), "storage"))
    expect(t).toContain("SQLite на этом Mac")
    expect(t).not.toContain("/srv/gora/files/workspaces")
    expect(t).toContain("отдельное подключение")
  })
})

// ── wiring ──────────────────────────────────────────────────────────────────

describe("runtimeTarget wiring", () => {
  it("forwards the form input, device ids and publishes returned statuses", async () => {
    const result = { restartRequired: true, target: {} }
    const status = { ...local, restartRequired: true, configured: { kind: "local" as const } }
    const client = {
      runtimeTarget: {
        connect: { mutate: vi.fn(async () => result) },
        disconnect: { mutate: vi.fn(async () => status) },
        reconnect: { mutate: vi.fn(async () => status) },
        restart: { mutate: vi.fn(async () => ({ ok: true })) },
        listDevices: { query: vi.fn(async () => []) },
        revokeDevice: { mutate: vi.fn(async () => ({})) },
      },
    }
    const api = createRuntimeTabApi(client as never)

    const input = { sshHost: "gora.example.com", bootstrapCode: "CODE" }
    await expect(api.connect(input)).resolves.toBe(result)
    expect(client.runtimeTarget.connect.mutate).toHaveBeenCalledWith(input)

    await api.revokeDevice("dev-2")
    expect(client.runtimeTarget.revokeDevice.mutate).toHaveBeenCalledWith({ deviceId: "dev-2" })

    expect(getRuntimeTarget()).toBeNull()
    await api.disconnect()
    expect(getRuntimeTarget()).toEqual(status)

    await api.restart()
    expect(client.runtimeTarget.restart.mutate).toHaveBeenCalledTimes(1)
  })

  it("buildConnectInput trims and never invents values", () => {
    expect(buildConnectInput({ ...EMPTY_FORM, sshHost: " h ", bootstrapCode: " c " })).toEqual({
      ok: true,
      input: { sshHost: "h", bootstrapCode: "c" },
    })
    expect(buildConnectInput({ ...EMPTY_FORM, sshHost: "h", bootstrapCode: "c", sshPort: "22x" })).toEqual({
      ok: false,
      code: "port-invalid",
    })
  })
})
