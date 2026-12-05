import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const f = vi.hoisted(() => ({ data: undefined as unknown, error: null as null | { data?: { code?: string } } }))

vi.mock("./settings-state", () => ({ settingsRouteAtom: {} }))
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock("jotai", async (importOriginal) => ({ ...(await importOriginal<typeof import("jotai")>()), useSetAtom: () => vi.fn() }))
vi.mock("../../lib/trpc", () => {
  const mutation = () => ({ useMutation: () => ({ mutate: vi.fn(), isPending: false }) })
  return { trpc: { runtimeTarget: { team: {
    overview: { useQuery: () => ({ data: f.data, isError: f.error !== null, error: f.error, refetch: vi.fn() }) },
    createInvite: mutation(), revokeInvite: mutation(), updateMember: mutation(), disableMember: mutation(), enableMember: mutation(), setProjectAccess: mutation(), dismissTelegramBanner: mutation(),
  } } } }
})
vi.mock("../../components/ui/select", () => ({
  Select: ({ children, value }: any) => <div data-select={value}>{children}</div>,
  SelectTrigger: ({ children, ...props }: any) => <button {...props}>{children}</button>,
  SelectContent: ({ children }: any) => <div>{children}</div>,
  SelectItem: ({ children, value }: any) => <span data-option={value}>{children}</span>,
}))
vi.mock("../../components/ui/icon-action", () => ({ IconAction: ({ label, children }: any) => <button aria-label={label}>{children}</button> }))

import { TeamSettings } from "./team-settings"

const owner = { id: "o", name: "Иван", role: "owner", status: "active", kind: "staff", terminalEnabled: true, nameSource: "user", createdAt: 1, lastSeenAt: 5, devices: [{ id: "d", label: "Mac", platform: "darwin", lastSeenAt: 5, restriction: "owner" }], telegram: [] }
const anna = { id: "a", name: "Анна", role: "member", status: "active", kind: "staff", terminalEnabled: false, nameSource: "invite", createdAt: 2, lastSeenAt: null, devices: [], telegram: [{ userId: "9", displayName: "Анна", username: "anna" }] }
const base = {
  me: { id: "o", name: "Иван" }, members: [owner], invites: [], license: { staff: 1, free: 5, overLimit: false },
  telegram: { count: 0, dismissed: false }, projects: [], invitesAvailable: true, ownerNameMissing: false,
}
const render = (serverConnected = true) => renderToStaticMarkup(<TeamSettings serverConnected={serverConnected} />)

beforeEach(() => { f.error = null; f.data = base })

describe("Settings → Команда", () => {
  it("in local mode says a team needs a server, and shows nothing else", () => {
    const html = render(false)
    expect(html).toContain("Команде нужен сервер")
    expect(html).toContain("Подключить сервер")
    expect(html).not.toContain("Участники")
  })

  it("while the owner works alone shows one sentence and one button", () => {
    const html = render()
    expect(html).toContain("Вы работаете один")
    expect(html).toContain("Пригласите людей, когда понадобится")
    expect(html).toContain("Сотрудников: 1 из 5 бесплатных")
    expect(html).toContain("Участники запускают агентов на вашем сервере")
  })

  it("lists members with role, status and devices, the waiting invitations and the project access", () => {
    f.data = {
      ...base,
      members: [owner, anna],
      invites: [{ id: "i1", memberId: "b", memberName: "Борис", expiresAt: Date.UTC(2026, 11, 6), status: "pending", deviceLimit: 2 }],
      license: { staff: 2, free: 5, overLimit: false },
      projects: [{ id: "p1", name: "Shop", access: "all", visibility: "normal" }, { id: "p2", name: "Bank", access: "owner", visibility: "private" }],
    }
    const html = render()
    expect(html).toContain("Иван")
    expect(html).toContain("(вы)")
    expect(html).toContain("Владелец")
    expect(html).toContain("Анна")
    expect(html).toContain("Устройств: 0")
    expect(html).toContain("Telegram: 1")
    expect(html).toContain("ещё не входил")
    expect(html).toContain("Борис")
    expect(html).toContain("Отозвать")
    expect(html).toContain('data-select="all"')
    expect(html).toContain("(приватный)")
    expect(html).toContain('data-settings-section="members"')
    expect(html).toContain('data-settings-section="invites"')
    expect(html).toContain('data-settings-section="access"')
  })

  it("from the sixth person shows the licence notice and blocks nothing", () => {
    f.data = { ...base, members: [owner, anna], license: { staff: 6, free: 5, overLimit: true } }
    const html = render()
    expect(html).toContain("В команде 6 человек")
    expect(html).toContain("Gora бесплатна для команд до 5 человек")
    expect(html).toContain("Ничего не отключается")
  })

  it("flags Telegram accounts that keep access to every project, and asks for the owner's name when the machine gave none", () => {
    f.data = { ...base, members: [owner, anna], telegram: { count: 2, dismissed: false }, ownerNameMissing: true }
    const html = render()
    expect(html).toContain("Из Telegram доступ ко всем проектам у: 2")
    expect(html).toContain("Оставить")
    expect(html).toContain("Выбрать проекты")
    expect(html).toContain("Укажите своё имя")
    f.data = { ...(f.data as object), telegram: { count: 2, dismissed: true } }
    expect(render()).not.toContain("Из Telegram доступ ко всем проектам")
  })

  it("tells a member the team is the owner's", () => {
    f.data = undefined
    f.error = { data: { code: "FORBIDDEN" } }
    expect(render()).toContain("Командой управляет владелец")
  })
})
