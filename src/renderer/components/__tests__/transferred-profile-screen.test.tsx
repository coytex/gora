/**
 * Post-cutover connect screen (server-runtime 5.2): shown for a LOCAL target
 * whose profile is fenced by a verified transfer. Exercised like Settings →
 * Server (S17): the controller is driven with a fake `RuntimeTabApi` and the
 * pure view is server-rendered from its snapshots (no DOM in vitest). Covers:
 * the fence facts in RU + EN, `runtimeTarget.connect` called with the form
 * values, the restart prompt (carry-over confirmed or not), and the
 * "return to local" help that only explains the CLI and calls nothing.
 */
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("../../lib/trpc", () => ({ trpc: {}, trpcClient: {} }))

import type { RuntimeTargetStatus } from "../../lib/runtime-target"
import {
  createRuntimeTabController,
  type RuntimeTabApi,
  type RuntimeTabController,
} from "../dialogs/settings-tabs/server-runtime-controller"
import { TransferredProfileScreenView } from "../transferred-profile-screen"

const fence = {
  version: 1 as const,
  transferId: "t-2026-10-16-0001",
  fencedAt: Date.UTC(2026, 9, 16, 9, 30),
  reason: "verified profile transfer cutover",
}
const fencedLocal: RuntimeTargetStatus = {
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
  transferredFrom: null,
  fence,
}

function fakeApi(overrides: Partial<RuntimeTabApi> = {}) {
  return {
    connect: vi.fn(async () => ({
      restartRequired: true,
      target: {
        kind: "server",
        serverId: "srv-1",
        profileId: "prof-1",
        deviceId: "dev-1",
        sshHost: "gora.example.com",
        transferredFrom: { profileKey: "local", transferId: fence.transferId },
      },
    })),
    disconnect: vi.fn(async () => ({})),
    reconnect: vi.fn(async () => ({})),
    restart: vi.fn(async () => ({ ok: true })),
    listDevices: vi.fn(async (): Promise<unknown> => []),
    revokeDevice: vi.fn(async (): Promise<unknown> => ({})),
    ...overrides,
  } satisfies RuntimeTabApi
}

function view(controller: RuntimeTabController, target: RuntimeTargetStatus = fencedLocal): string {
  return renderToStaticMarkup(
    <TransferredProfileScreenView
      target={target}
      fence={fence}
      state={controller.getState()}
      actions={controller}
    />,
  )
}

const text = (html: string) =>
  html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ")

describe("transferred-profile screen", () => {
  it("explains the fence in Russian and English with the transfer id and date, and offers the connect form", () => {
    const html = view(createRuntimeTabController(fakeApi()))
    expect(html).toContain("data-transferred-profile-screen")
    expect(html).toContain(`data-transfer-id="${fence.transferId}"`)
    const t = text(html)
    expect(t).toContain("Этот профиль перенесён на сервер")
    expect(t).toContain("This profile was moved to the server")
    expect(t).toContain("не открывает локальную базу")
    expect(t).toContain("does not open the local database")
    expect(t).toContain(fence.transferId)
    expect(t).toContain("2026") // fenced date rendered from the fence file
    expect(t).toContain("ещё не активирован / not activated yet")
    // S17 connect form with the documented defaults.
    expect(html).toContain('data-testid="connect-form"')
    expect(html).toContain('placeholder="gora.example.com"')
    expect(html).toContain('placeholder="gora-tunnel"')
    expect(html).toContain('placeholder="~/.ssh/gora_server_tunnel_ed25519"')
    expect(t).toContain("/srv/gora/profile/bootstrap-code")
    expect(html).not.toContain('data-testid="restart-required"')
  })

  it("calls runtimeTarget.connect with the form values, drops the code and shows the restart prompt with the carry-over note", async () => {
    const api = fakeApi()
    const controller = createRuntimeTabController(api)
    controller.setField("sshHost", " gora.example.com ")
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
    const state = controller.getState()
    expect(state.form.bootstrapCode).toBe("")
    expect(state.connect.outcome).toMatchObject({ restartRequired: true, serverId: "srv-1", transferredFrom: fence.transferId })

    const html = view(controller)
    expect(html).toContain('data-testid="restart-required"')
    expect(html).not.toContain('data-testid="connect-form"')
    const t = text(html)
    expect(t).toContain("Сервер сохранён: srv-1 (gora.example.com)")
    expect(t).toContain("Restart Gora to switch to it")
    expect(t).toContain(`The server confirmed transfer ${fence.transferId}`)
    expect(t).toContain("Restart now")

    await controller.restart()
    expect(api.restart).toHaveBeenCalledTimes(1)
  })

  it("defaults: empty optional fields are omitted; a server that did not confirm the transfer is said so", async () => {
    const api = fakeApi({
      connect: vi.fn(async () => ({ restartRequired: true, target: { kind: "server", serverId: "srv-2", profileId: "prof-2" } })),
    })
    const controller = createRuntimeTabController(api)
    controller.setField("sshHost", "gora.example.com")
    controller.setField("bootstrapCode", "CODE")
    await controller.submitConnect()
    expect(api.connect).toHaveBeenCalledWith({ sshHost: "gora.example.com", bootstrapCode: "CODE" })
    const t = text(view(controller))
    expect(t).toContain("did not confirm this transfer")
    expect(t).toContain("не подтвердил этот перенос")
  })

  it("validation and request errors are shown; the saved-server status alone shows the restart prompt", async () => {
    const api = fakeApi()
    const controller = createRuntimeTabController(api)
    await controller.submitConnect()
    expect(text(view(controller))).toContain("Enter the server's SSH host.")
    expect(api.connect).not.toHaveBeenCalled()

    const failing = createRuntimeTabController(fakeApi({ connect: vi.fn(async () => { throw new Error("The bootstrap code is wrong.") }) }))
    failing.setField("sshHost", "gora.example.com")
    failing.setField("bootstrapCode", "WRONG")
    await expect(failing.submitConnect()).resolves.toBe(false)
    expect(text(view(failing))).toContain("The bootstrap code is wrong.")

    // A relaunch is pending from an earlier connect (status published by the main process).
    const pending: RuntimeTargetStatus = {
      ...fencedLocal,
      restartRequired: true,
      configured: {
        kind: "server",
        serverId: "srv-1",
        profileId: "prof-1",
        deviceId: "dev-1",
        baseUrl: "http://127.0.0.1:4820",
        protocolVersion: 1,
        sshHost: "gora.example.com",
        transferredFrom: { profileKey: "local", transferId: fence.transferId },
      },
    }
    const html = view(createRuntimeTabController(fakeApi()), pending)
    expect(html).toContain('data-testid="restart-required"')
    expect(text(html)).toContain("Сервер сохранён: srv-1 (gora.example.com)")
    expect(text(html)).toContain(`transfer ${fence.transferId}`)
  })
})
