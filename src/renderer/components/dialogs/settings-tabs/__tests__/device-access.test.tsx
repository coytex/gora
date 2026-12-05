/**
 * Settings → Devices & access (device roles).
 *
 * Like the Server tab test: the controller is driven with a fake
 * `DeviceAccessApi`, and `DeviceAccessView` is server-rendered from its
 * snapshots. Covers the setRole call shape, the last-owner guard, the custom
 * editor producing a valid permissions object, owner-only controls, error
 * wording, tokens, audit and the fallback to the plain list.
 */
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import { TooltipProvider } from "../../../ui/tooltip"

vi.mock("../../../../lib/trpc", () => ({
  trpc: (() => { const hooks: Record<string, unknown> = { useQuery: () => ({}), useMutation: () => ({}), useUtils: () => ({}) }; const node: unknown = new Proxy({}, { get: (_t, key) => hooks[key as string] ?? node }); return node })(),
  trpcClient: {},
}))

vi.mock("../../../../lib/atoms", async () => {
  const { atom } = await import("jotai")
  return { agentsSettingsDialogActiveTabAtom: atom("preferences") }
})

import { DEVICE_AREAS, normalizeRole, permissionsOf } from "../../../../../shared/device-roles"
import { resetRuntimeTargetForTests, type RuntimeTargetStatus } from "../../../../lib/runtime-target"
import { providerStatusSource } from "../../../../features/agents/hooks/use-provider-availability"
import { ServerRuntimeTabView } from "../agents-server-runtime-tab"
import {
  buildRoleInput,
  createDeviceAccessController,
  customStartPermissions,
  isLastOwner,
  levelsForArea,
  normalizeOverview,
  projectsNeedTerminal,
  withAreaLevel,
  type DeviceAccessApi,
  type DeviceAccessController,
} from "../device-access-controller"
import { createDeviceAccessApi, DeviceAccessView } from "../device-access-section"
import { createRuntimeTabController, type RuntimeTabApi } from "../server-runtime-controller"

// ── fixtures ────────────────────────────────────────────────────────────────

const owner = { preset: "owner" }
const device = (id: string, label: string, role: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  id,
  label,
  platform: "darwin",
  createdAt: 1_700_000_000_000,
  lastSeenAt: 1_700_000_500_000,
  revokedAt: null,
  current: false,
  role,
  sessions: [],
  ...extra,
})

const overview = (extra: Record<string, unknown> = {}) => ({
  devices: [
    device("dev-1", "Work MacBook", owner, {
      current: true,
      sessions: [{ id: "s-1", kind: "device", ownerId: "dev-1", connectedAt: 1_700_000_600_000, remoteAddress: "10.0.0.5", userAgent: "Gora/1.0 (Mac)" }],
    }),
    device("dev-2", "Pixel", { preset: "projects" }, { platform: "android" }),
    device("dev-3", "Old laptop", { preset: "viewer" }, { revokedAt: 1_650_000_000_000 }),
  ],
  agentTokens: [
    { id: "tok-1", name: "ci-bot", scopes: ["chats:read", "projects:write"], createdBy: "dev-1", createdAt: 1_700_000_000_000, expiresAt: null, lastSeenAt: null, revokedAt: null, sessions: [] },
  ],
  lockedAssistant: [
    { id: "lock-1", deviceId: "dev-2", subChatId: "sc-1", createdAt: 1_700_000_000_000, lastSeenAt: null, revokedAt: null, sessions: [] },
  ],
  audit: [
    { id: "a-1", at: 1_700_000_700_000, actorDeviceId: "dev-1", action: "role-changed", targetKind: "device", targetId: "dev-2", detail: { from: { preset: "owner" }, to: { preset: "projects" } } },
    { id: "a-2", at: 1_700_000_800_000, actorDeviceId: null, action: "revoked", targetKind: "agent-token", targetId: "tok-gone", detail: { name: "old-cli" } },
  ],
  ownerCount: 1,
  sessionsAvailable: true,
  ...extra,
})

const meOwner = { kind: "device", deviceId: "dev-1", role: owner, permissions: permissionsOf({ preset: "owner" }), isOwner: true }
const meViewer = { kind: "device", deviceId: "dev-2", role: { preset: "viewer" }, permissions: permissionsOf({ preset: "viewer" }), isOwner: false }

function fakeApi(overrides: Partial<DeviceAccessApi> = {}) {
  const api = {
    me: vi.fn(async (): Promise<unknown> => meOwner),
    overview: vi.fn(async (): Promise<unknown> => overview()),
    setRole: vi.fn(async (input: unknown): Promise<unknown> => input),
    rename: vi.fn(async (input: unknown): Promise<unknown> => input),
    disconnect: vi.fn(async (input: { deviceId: string }): Promise<unknown> => ({ ...input, closed: 1, self: false })),
    revokeDevice: vi.fn(async (input: { deviceId: string }): Promise<unknown> => ({ ...input, revoked: true, alreadyRevoked: false, self: false })),
    revokeLockedAssistant: vi.fn(async (input: { deviceId: string }): Promise<unknown> => ({ ...input, revoked: 1 })),
    revokeAgentToken: vi.fn(async (input: { tokenId: string }): Promise<unknown> => ({ ...input, revoked: true })),
    ...overrides,
  }
  return api satisfies DeviceAccessApi
}

const remoteError = (message: string, data: Record<string, unknown>) => Object.assign(new Error(message), { data })

const render = (controller: DeviceAccessController) =>
  renderToStaticMarkup(
    <TooltipProvider>
      <DeviceAccessView state={controller.getState()} actions={controller} />
    </TooltipProvider>,
  )

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")

/** The markup of one device row. */
const row = (html: string, id: string) => {
  const start = html.indexOf(`data-device-id="${id}"`)
  expect(start).toBeGreaterThan(-1)
  const ends = [html.indexOf("data-device-id=", start + 10), html.indexOf('data-testid="access-tokens"', start)].filter((index) => index !== -1)
  return html.slice(start, ends.length ? Math.min(...ends) : undefined)
}

async function loaded(overrides: Partial<DeviceAccessApi> = {}) {
  const api = fakeApi(overrides)
  const controller = createDeviceAccessController(api)
  await controller.refresh()
  return { api, controller }
}

afterEach(() => {
  resetRuntimeTargetForTests()
})

// ── roles ───────────────────────────────────────────────────────────────────

describe("Devices & access: roles", () => {
  it("lists devices with name, role, platform and a plain «была …»; the added date and sessions are one click away", async () => {
    const { controller } = await loaded()
    expect(controller.getState().status).toBe("ready")
    const html = render(controller)
    const t = text(html)
    expect(t).toContain("Work MacBook")
    expect(t).toContain("Это устройство")
    expect(t).toContain("android")
    expect(text(row(html, "dev-1"))).toMatch(/была 1[45] ноября/)
    expect(text(row(html, "dev-1"))).not.toContain("Активность")
    // Behind «Подробнее» of the device: the added date, the sessions with their address; never the client string.
    const details = text(row(html, "dev-1").slice(row(html, "dev-1").indexOf('data-testid="device-sessions"')))
    expect(details).toContain("Подробнее")
    expect(details).toContain("Добавлено")
    expect(details).toContain("1 сеанс")
    expect(details).toContain("10.0.0.5")
    expect(t).not.toContain("Gora/1.0 (Mac)")
    // The role explanation is a tooltip, not a line of text.
    expect(row(html, "dev-1")).toContain('title="Всё, включая устройства и роли"')
    expect(text(row(html, "dev-2"))).toContain("Работа с проектами")
    // The revoked device has no role picker and no actions.
    expect(row(html, "dev-3")).not.toContain('aria-label="Отозвать…"')
    expect(text(row(html, "dev-3"))).toContain("отозвано")
  })

  it("tokens and the access log sit under one «Подробнее»; empty groups are not listed", async () => {
    const { controller } = await loaded()
    const html = render(controller)
    const more = html.slice(html.indexOf('data-testid="access-more"'))
    expect(text(more)).toContain("Подробнее")
    expect(text(more)).toContain("Доступ для агентов")
    expect(text(more)).toContain("Журнал доступа")
    const quiet = await loaded({ overview: vi.fn(async () => overview({ agentTokens: [], lockedAssistant: [] })) })
    const t = text(render(quiet.controller))
    expect(t).not.toContain("Токенов агентов нет")
    expect(t).not.toContain("Ни один телефон не включил")
  })

  it("«Убрать неактивные» revokes devices not seen for a month, never this Mac, and asks nothing about the others", async () => {
    const { api, controller } = await loaded()
    const html = render(controller)
    expect(text(html)).toContain("Убрать неактивные (1)")
    expect(await controller.revokeInactive(1_700_000_500_000 + 40 * 24 * 60 * 60 * 1000)).toBe(true)
    expect(api.revokeDevice).toHaveBeenCalledTimes(1)
    expect(api.revokeDevice).toHaveBeenCalledWith({ deviceId: "dev-2" })
  })

  it("applies a preset with the exact setRole shape and reloads", async () => {
    const { api, controller } = await loaded()
    await expect(controller.pickRole("dev-2", "viewer")).resolves.toBe(true)
    expect(api.setRole).toHaveBeenCalledTimes(1)
    expect(api.setRole).toHaveBeenCalledWith({ deviceId: "dev-2", role: { preset: "viewer" } })
    expect(api.overview).toHaveBeenCalledTimes(2)
    // Picking the current preset sends nothing.
    await expect(controller.pickRole("dev-2", "projects")).resolves.toBe(false)
    expect(api.setRole).toHaveBeenCalledTimes(1)
  })

  it("keeps the last owner: no downgrade, no revoke, a hint instead", async () => {
    const { api, controller } = await loaded()
    const state = controller.getState()
    const lastOwner = state.overview!.devices.find((d) => d.id === "dev-1")!
    expect(isLastOwner(lastOwner, state.overview)).toBe(true)

    await expect(controller.pickRole("dev-1", "viewer")).resolves.toBe(false)
    await expect(controller.pickRole("dev-1", "custom")).resolves.toBe(false)
    controller.askConfirm({ kind: "device", id: "dev-1" })
    expect(controller.getState().confirm).toBeNull()
    expect(api.setRole).not.toHaveBeenCalled()
    expect(api.revokeDevice).not.toHaveBeenCalled()

    const html = row(render(controller), "dev-1")
    expect(html).toContain('data-testid="last-owner-hint"')
    expect(text(html)).toContain("Это единственный владелец")
    expect(html).toMatch(/aria-label="Последнего владельца нельзя отозвать"[^>]*disabled=""|disabled=""[^>]*aria-label="Последнего владельца нельзя отозвать"/)

    // With a second owner the guard lifts.
    const two = await loaded({ overview: vi.fn(async () => overview({ ownerCount: 2 })) })
    await expect(two.controller.pickRole("dev-1", "viewer")).resolves.toBe(true)
    expect(two.api.setRole).toHaveBeenCalledWith({ deviceId: "dev-1", role: { preset: "viewer" } })
  })

  it("the custom editor produces a complete, valid permissions object", async () => {
    const { api, controller } = await loaded()
    await expect(controller.pickRole("dev-2", "custom")).resolves.toBe(true)
    // Opening the editor sends nothing; it starts from «projects».
    expect(api.setRole).not.toHaveBeenCalled()
    expect(controller.getState().custom).toEqual({ deviceId: "dev-2", permissions: permissionsOf({ preset: "projects" }) })

    controller.setCustomArea("hub", "read")
    controller.setCustomArea("terminal", "none")
    controller.setCustomArea("settings", "full")
    // Device management stays with the owner: «full» is clamped to view.
    controller.setCustomArea("devices", "full")
    controller.setCustomScope("projects")

    const html = render(controller)
    expect(html).toContain('data-testid="custom-editor"')
    const t = text(html)
    for (const label of ["Чаты и агенты", "Проекты и код", "Терминал", "Файлы", "Хаб (чат с ассистентом)", "Личное: Сегодня, Контакты, Финансы, Память", "Команда", "Настройки и провайдеры", "Устройства и сеансы", "Доступ ИИ к Mac", "Личное облако"]) {
      expect(t).toContain(label)
    }
    expect(t).toContain("Весь сервер")
    expect(t).toContain("Только проекты")
    expect(html).toContain('data-testid="shell-hint-settings"')
    expect(html).not.toContain('data-testid="shell-hint-terminal"')
    // Projects in full without a full terminal: kept as chosen, with the hint.
    expect(html).toContain('data-testid="projects-terminal-hint"')
    expect(t).toContain("Для изменений в проектах нужен и полный терминал")
    // The devices row offers only «Нет» and «Просмотр».
    const devicesRow = html.slice(html.indexOf('data-area="devices"'), html.indexOf('data-area="mac"'))
    expect(devicesRow).toContain('data-value="read"')
    expect(devicesRow).not.toContain('data-value="full"')

    await expect(controller.saveCustom()).resolves.toBe(true)
    expect(api.setRole).toHaveBeenCalledTimes(1)
    const call = vi.mocked(api.setRole).mock.calls[0]![0] as unknown as { deviceId: string; role: { preset: string; permissions: { areas: Record<string, string>; fileScope: string } } }
    expect(call.deviceId).toBe("dev-2")
    expect(call.role.preset).toBe("custom")
    expect(Object.keys(call.role.permissions.areas).sort()).toEqual([...DEVICE_AREAS].sort())
    expect(call.role.permissions).toEqual({
      areas: { chats: "full", projects: "full", terminal: "none", files: "full", hub: "read", personal: "none", team: "none", settings: "full", devices: "read", mac: "none", vault: "none" },
      fileScope: "projects",
    })
    // The server stores projects read-only until the terminal is full too.
    expect(normalizeRole(call.role.preset, call.role.permissions)).toEqual({
      preset: "custom",
      permissions: { ...call.role.permissions, areas: { ...call.role.permissions.areas, projects: "read" } },
    })
    expect(controller.getState().custom).toBeNull()
  })

  it("hints that project writes need the terminal only while it is not full", async () => {
    const { api, controller } = await loaded()
    await expect(controller.pickRole("dev-2", "custom")).resolves.toBe(true)
    // «Projects» preset start: projects and terminal both full, no hint.
    expect(render(controller)).not.toContain('data-testid="projects-terminal-hint"')
    controller.setCustomArea("terminal", "read")
    expect(controller.getState().custom?.permissions.areas.projects).toBe("full")
    expect(render(controller)).toContain('data-testid="projects-terminal-hint"')
    controller.setCustomArea("projects", "read")
    expect(render(controller)).not.toContain('data-testid="projects-terminal-hint"')
    controller.setCustomArea("projects", "full")
    controller.setCustomArea("terminal", "full")
    expect(render(controller)).not.toContain('data-testid="projects-terminal-hint"')
    expect(projectsNeedTerminal(controller.getState().custom!.permissions)).toBe(false)

    controller.setCustomArea("terminal", "none")
    await expect(controller.saveCustom()).resolves.toBe(true)
    // What the user chose is sent; the server normalizes.
    const call = vi.mocked(api.setRole).mock.calls[0]![0] as unknown as { role: { permissions: { areas: Record<string, string> } } }
    expect(call.role.permissions.areas).toMatchObject({ projects: "full", terminal: "none" })
  })

  it("custom helpers clamp and fill", () => {
    expect(levelsForArea("devices")).toEqual(["none", "read"])
    expect(levelsForArea("terminal")).toEqual(["none", "read", "full"])
    const start = customStartPermissions({ role: { preset: "owner" }, permissions: permissionsOf({ preset: "owner" }) })
    expect(start).toEqual(permissionsOf({ preset: "projects" }))
    expect(withAreaLevel(start, "devices", "full").areas.devices).toBe("read")
    expect(buildRoleInput("viewer")).toEqual({ preset: "viewer" })
    const custom = buildRoleInput("custom", { areas: { chats: "full" }, fileScope: "nowhere" } as never)
    expect(custom.permissions?.fileScope).toBe("projects")
    expect(Object.keys(custom.permissions!.areas)).toHaveLength(DEVICE_AREAS.length)
  })

  it("renames inline, trimming, and never sends an empty name", async () => {
    const { api, controller } = await loaded()
    controller.startRename("dev-2")
    expect(render(controller)).toContain('aria-label="Название устройства"')
    controller.setRenameDraft("   ")
    await expect(controller.commitRename()).resolves.toBe(false)
    controller.setRenameDraft("  Pixel 9  ")
    await expect(controller.commitRename()).resolves.toBe(true)
    expect(api.rename).toHaveBeenCalledTimes(1)
    expect(api.rename).toHaveBeenCalledWith({ deviceId: "dev-2", label: "Pixel 9" })
    expect(controller.getState().rename).toBeNull()
  })

  it("disconnects now without a confirmation and revokes only after one", async () => {
    const { api, controller } = await loaded()
    await controller.disconnect("dev-1")
    expect(api.disconnect).toHaveBeenCalledWith({ deviceId: "dev-1" })

    await expect(controller.confirm()).resolves.toBe(false)
    controller.askConfirm({ kind: "device", id: "dev-2" })
    const html = render(controller)
    expect(html).toContain('data-testid="access-confirm"')
    expect(text(html)).toContain("Отозвать «Pixel»?")
    expect(api.revokeDevice).not.toHaveBeenCalled()
    controller.cancelConfirm()
    expect(render(controller)).not.toContain('data-testid="access-confirm"')

    controller.askConfirm({ kind: "device", id: "dev-2" })
    await expect(controller.confirm()).resolves.toBe(true)
    expect(api.revokeDevice).toHaveBeenCalledWith({ deviceId: "dev-2" })
  })
})

// ── owner-only controls ─────────────────────────────────────────────────────

describe("Devices & access: a device that is not the owner", () => {
  it("sees its own role read-only and no management controls", async () => {
    const { api, controller } = await loaded({ me: vi.fn(async () => meViewer) })
    const html = render(controller)
    const t = text(html)
    expect(html).toContain('data-testid="access-my-role"')
    expect(t).toContain("Роль этого устройства: Только просмотр")
    expect(t).toContain("Роли и устройства меняет только владелец.")
    expect(html).not.toContain('aria-label="Отозвать…"')
    expect(html).not.toContain('aria-label="Переименовать"')
    expect(html).not.toContain("Роль устройства «")
    expect(html).toContain('data-testid="role-readonly"')

    await expect(controller.pickRole("dev-1", "viewer")).resolves.toBe(false)
    controller.askConfirm({ kind: "device", id: "dev-1" })
    await expect(controller.confirm()).resolves.toBe(false)
    expect(api.setRole).not.toHaveBeenCalled()
    expect(api.revokeDevice).not.toHaveBeenCalled()
  })

  it("shows the server's refusal when the role cannot see the device list", async () => {
    const { controller } = await loaded({
      me: vi.fn(async () => meViewer),
      overview: vi.fn(async () => {
        throw remoteError("Нет прав: роль «Только просмотр» не разрешает раздел «Устройства и сеансы»", { code: "FORBIDDEN", cause: "DEVICE_ROLE_FORBIDDEN", area: "devices" })
      }),
    })
    expect(controller.getState()).toMatchObject({ status: "error", error: { cause: "DEVICE_ROLE_FORBIDDEN" } })
    const t = text(render(controller))
    expect(t).toContain("Роль этого устройства: Только просмотр")
    expect(t).toContain("не разрешает раздел «Устройства и сеансы»")
  })
})

// ── errors ──────────────────────────────────────────────────────────────────

describe("Devices & access: errors", () => {
  it("LAST_OWNER shows the localized hint; other refusals show the server message", async () => {
    const { controller } = await loaded({
      overview: vi.fn(async () => overview({ ownerCount: 2 })),
      setRole: vi.fn(async () => {
        throw remoteError("last owner", { code: "PRECONDITION_FAILED", cause: "LAST_OWNER" })
      }),
      rename: vi.fn(async () => {
        throw remoteError("Устройство не найдено", { code: "NOT_FOUND" })
      }),
    })
    await expect(controller.pickRole("dev-1", "viewer")).resolves.toBe(false)
    expect(controller.getState().actionError).toMatchObject({ targetId: "dev-1", cause: "LAST_OWNER" })
    const ownerRow = text(row(render(controller), "dev-1"))
    expect(ownerRow).toContain("Это единственный владелец")
    expect(ownerRow).not.toContain("last owner")

    controller.startRename("dev-2")
    controller.setRenameDraft("New name")
    await expect(controller.commitRename()).resolves.toBe(false)
    expect(text(row(render(controller), "dev-2"))).toContain("Устройство не найдено")
  })

  it("falls back to the plain device list on a server without runtime.access", async () => {
    const { controller } = await loaded({
      me: vi.fn(async () => {
        throw remoteError("No procedure found", { code: "NOT_FOUND" })
      }),
    })
    expect(controller.getState().status).toBe("unavailable")

    const legacyApi: RuntimeTabApi = {
      connect: vi.fn(async () => ({ restartRequired: false })),
      disconnect: vi.fn(async () => ({})),
      reconnect: vi.fn(async () => ({})),
      restart: vi.fn(async () => ({})),
      listDevices: vi.fn(async () => [{ id: "dev-9", label: "Legacy Mac", platform: "darwin", createdAt: 1, lastSeenAt: 2, revokedAt: null, current: true }]),
      revokeDevice: vi.fn(async () => ({})),
    }
    const legacy = createRuntimeTabController(legacyApi)
    await legacy.refreshDevices()
    const target = {
      kind: "server", serverId: "srv-1", profileId: "prof-1", deviceId: "dev-9", baseUrl: "http://127.0.0.1:1", sshHost: "h", protocolVersion: 1,
      status: "connected", lastError: null, tunnel: null, restartRequired: false,
      configured: { kind: "server", serverId: "srv-1", profileId: "prof-1", deviceId: "dev-9", baseUrl: "http://127.0.0.1:1", protocolVersion: 1, sshHost: "h" },
    } as RuntimeTargetStatus
    const props = {
      target, state: legacy.getState(), actions: legacy, providers: { state: "loading" as const, snapshot: null, error: null },
      providerSource: providerStatusSource(target), unavailableProcedures: null, part: "devices" as const,
    }
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <ServerRuntimeTabView {...props} access={{ state: controller.getState(), actions: controller }} />
      </TooltipProvider>,
    )
    expect(text(html)).toContain("Legacy Mac")
    expect(html).not.toContain('data-testid="device-access"')

    // With runtime.access the same section shows the access view.
    const ready = await loaded()
    const withAccess = renderToStaticMarkup(
      <TooltipProvider>
        <ServerRuntimeTabView {...props} access={{ state: ready.controller.getState(), actions: ready.controller }} />
      </TooltipProvider>,
    )
    expect(withAccess).toContain('data-testid="device-access"')
    expect(text(withAccess)).toContain("Устройства и роли")
  })
})

// ── tokens & audit ──────────────────────────────────────────────────────────

describe("Devices & access: tokens and audit", () => {
  it("lists agent and lock-screen tokens and revokes them by the right id", async () => {
    const { api, controller } = await loaded()
    const t = text(render(controller))
    expect(t).toContain("ci-bot")
    expect(t).toContain("Права: chats:read, projects:write")
    expect(t).toContain("Телефон «Pixel»")

    controller.askConfirm({ kind: "agent-token", id: "tok-1" })
    expect(text(render(controller))).toContain("Отозвать токен «ci-bot»?")
    await controller.confirm()
    expect(api.revokeAgentToken).toHaveBeenCalledWith({ tokenId: "tok-1" })

    controller.askConfirm({ kind: "locked-assistant", id: "dev-2" })
    await controller.confirm()
    expect(api.revokeLockedAssistant).toHaveBeenCalledWith({ deviceId: "dev-2" })
  })

  it("shows who changed what, with from → to for role changes", async () => {
    const { controller } = await loaded()
    const html = render(controller)
    const audit = text(html.slice(html.indexOf('data-testid="access-audit"')))
    expect(audit).toContain("Журнал доступа")
    expect(audit).toContain("роль изменена")
    expect(audit).toContain("Владелец → Работа с проектами")
    expect(audit).toContain("сервер")
    expect(audit).toContain("отозвано")
    expect(audit).toContain("токен «old-cli»")
  })

  it("shows pairings, issued pairing codes and created tokens", async () => {
    const audit = [
      { id: "a-3", at: 1_700_000_900_000, actorDeviceId: null, action: "paired", targetKind: "device", targetId: "dev-new", detail: { label: "New iPhone", platform: "ios", role: { preset: "owner" } } },
      { id: "a-4", at: 1_700_000_910_000, actorDeviceId: "dev-1", action: "pairing-issued", targetKind: "device", targetId: "dev-1", detail: null },
      { id: "a-5", at: 1_700_000_920_000, actorDeviceId: "dev-1", action: "token-created", targetKind: "agent-token", targetId: "tok-1", detail: { name: "ci-bot", scopes: ["chats:read"] } },
      { id: "a-6", at: 1_700_000_930_000, actorDeviceId: "dev-2", action: "token-created", targetKind: "locked-assistant-token", targetId: "lock-1", detail: { subChatId: "sc-1" } },
      { id: "a-7", at: 1_700_000_940_000, actorDeviceId: "dev-1", action: "future-thing", targetKind: "device", targetId: "dev-2", detail: null },
    ]
    const { controller } = await loaded({ overview: vi.fn(async (): Promise<unknown> => overview({ audit })) })
    const html = render(controller)
    const section = html.slice(html.indexOf('data-testid="access-audit"'))
    const shown = text(section)
    expect(shown).toContain("сопряжено")
    expect(shown).toContain("New iPhone")
    expect(shown).toContain("выдан код сопряжения")
    expect(shown).toContain("Work MacBook")
    expect(shown).toContain("создан токен")
    expect(shown).toContain("токен «ci-bot»")
    // A lock-screen token logged by its token id still names the phone.
    expect(shown).toContain("экран блокировки «Pixel»")
    // An action this build does not know gets a neutral label, never a raw key.
    expect(shown).toContain("изменение доступа")
    expect(shown).not.toContain("auditActions")
    expect(section).toContain('data-audit-action="unknown"')
  })

  it("survives malformed overview data", () => {
    const parsed = normalizeOverview({
      devices: [null, { id: "" }, { id: "x", role: { preset: "root" } }],
      audit: [{ id: "a", at: 1, action: "drop-table", targetKind: "device" }, { id: "b", at: 2, action: "paired", targetKind: "table" }, { id: "c", action: "paired", targetKind: "device" }],
    })
    expect(parsed.devices).toHaveLength(1)
    // An unknown preset is never the owner.
    expect(parsed.devices[0]!.role).toEqual({ preset: "viewer" })
    // An unknown action is kept as the neutral "unknown"; an unknown target or a missing time drops the entry.
    expect(parsed.audit).toEqual([{ id: "a", at: 1, actorDeviceId: null, action: "unknown", targetKind: "device", targetId: "", detail: null }])
    expect(parsed.ownerCount).toBe(0)
  })
})

// ── wiring ──────────────────────────────────────────────────────────────────

describe("runtimeTarget.access wiring", () => {
  it("forwards every call to the matching runtimeTarget procedure", async () => {
    const q = () => ({ query: vi.fn(async () => ({})) })
    const m = () => ({ mutate: vi.fn(async () => ({})) })
    const client = {
      runtimeTarget: {
        access: { me: q(), overview: q(), setRole: m(), rename: m(), disconnect: m(), revokeDevice: m(), revokeLockedAssistant: m() },
        agentTokens: { revoke: m() },
      },
    }
    const api = createDeviceAccessApi(client as never)
    await api.me()
    await api.overview()
    await api.setRole({ deviceId: "d", role: { preset: "viewer" } })
    await api.rename({ deviceId: "d", label: "L" })
    await api.disconnect({ deviceId: "d" })
    await api.revokeDevice({ deviceId: "d" })
    await api.revokeLockedAssistant({ deviceId: "d" })
    await api.revokeAgentToken({ tokenId: "t" })
    const access = client.runtimeTarget.access
    expect(access.me.query).toHaveBeenCalledTimes(1)
    expect(access.overview.query).toHaveBeenCalledTimes(1)
    expect(access.setRole.mutate).toHaveBeenCalledWith({ deviceId: "d", role: { preset: "viewer" } })
    expect(access.rename.mutate).toHaveBeenCalledWith({ deviceId: "d", label: "L" })
    expect(access.disconnect.mutate).toHaveBeenCalledWith({ deviceId: "d" })
    expect(access.revokeDevice.mutate).toHaveBeenCalledWith({ deviceId: "d" })
    expect(access.revokeLockedAssistant.mutate).toHaveBeenCalledWith({ deviceId: "d" })
    expect(client.runtimeTarget.agentTokens.revoke.mutate).toHaveBeenCalledWith({ tokenId: "t" })
  })
})
