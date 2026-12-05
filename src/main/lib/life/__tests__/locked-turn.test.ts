import { describe, expect, it, vi } from "vitest"
import { deviceContextSchema, formatDeviceContextBlock } from "../../../../shared/device-context"
import { createDeviceRequestBroker } from "../../device/device-requests"
import { LOCKED_PROMPT_BLOCK, LOCKED_TOOL_NAMES, LOCKED_UNLOCK_REPLY, lockedHubTools } from "../locked-turn"

const locked = { timeZone: "Europe/Moscow", platform: "android", locked: true } as const
const parse = (r: { content: { text: string }[] }) => JSON.parse(r.content[0]!.text)

describe("locked phone turns", () => {
  it("accepts deviceContext.locked and drops the full phone guidance from the prompt", () => {
    expect(deviceContextSchema.parse(locked).locked).toBe(true)
    expect(formatDeviceContextBlock(locked)).not.toContain("SMS")
    expect(formatDeviceContextBlock({ ...locked, locked: false })).toContain("SMS")
    expect(LOCKED_PROMPT_BLOCK).toContain(LOCKED_UNLOCK_REPLY)
  })

  it("exposes only the lock-screen tools", () => {
    expect(Object.keys(lockedHubTools({ sourceChatId: "hub", deviceContext: locked })).sort()).toEqual([...LOCKED_TOOL_NAMES].sort())
  })

  it("device_action: forbidden actions ask to unlock without reaching the phone; contacts come back as names and numbers", async () => {
    const broker = createDeviceRequestBroker()
    const wait = vi.spyOn(broker, "wait")
    const tools = lockedHubTools({ sourceChatId: "hub", deviceContext: locked, runId: "r1", broker })
    for (const action of ["sms.send", "messengers.open", "notifications.recent", "settings.open", "camera.capture"]) {
      expect(parse(await tools.device_action.handler({ action, to: "+7", text: "x", app: "telegram", panel: "wifi" }))).toMatchObject({ status: "needs_unlock", needsUnlock: true })
    }
    expect(wait).not.toHaveBeenCalled()

    const pending = tools.device_action.handler({ action: "contacts.search", query: "мама" }, { toolCallId: "t1" })
    await new Promise((r) => setTimeout(r, 0))
    broker.report({ runId: "r1", toolCallId: "t1", action: "contacts.search", ok: true, result: { contacts: [{ id: "1", name: "Мама", numbers: [{ number: "+7999", label: "mobile", extra: "x" }], emails: ["m@x.ru"], relation: "mother", note: "secret" }] } })
    const out = parse(await pending)
    expect(JSON.stringify(out)).not.toMatch(/m@x\.ru|secret|mother/)
    expect(out.result.contacts).toEqual([{ id: "1", name: "Мама", numbers: [{ number: "+7999", label: "mobile" }] }])
  })

  it("reminders: create works, list is today only, other actions ask to unlock", async () => {
    const create = vi.fn(() => ({ id: "x", title: "t", dueAt: new Date(), rrule: null, status: "open", snoozedUntil: null, timeZone: null }))
    const list = vi.fn((_: { from?: number; to?: number }) => [])
    const service = { create, list } as never
    const tools = lockedHubTools({ sourceChatId: "hub", deviceContext: locked }, { reminders: () => service })
    expect(parse(await tools.reminders.handler({ action: "create", title: "Купить хлеб", dueAtLocal: "2026-10-24T19:00:00+03:00" })).status).toBe("created")
    await tools.reminders.handler({ action: "list" })
    const range = list.mock.calls[0]![0]
    expect(range.to! - range.from!).toBe(86_400_000 - 1)
    expect(new Date(range.from!).toISOString().endsWith("T21:00:00.000Z")).toBe(true) // 00:00 Moscow
    expect(parse(await tools.reminders.handler({ action: "delete", id: "x" })).needsUnlock).toBe(true)
  })

  it("request_unlock returns the marker", async () => {
    const tools = lockedHubTools({ sourceChatId: "hub", deviceContext: locked })
    expect(parse(await tools.request_unlock.handler())).toEqual({ status: "needs_unlock", needsUnlock: true, reply: LOCKED_UNLOCK_REPLY })
  })
})

describe("tool factories", () => {
  it("a locked hub turn gets only the allowlist from both factories", async () => {
    const { createLifeAcpTools, createGoraLifeMcpServer } = await import("../mcp-server")
    expect(Object.keys(createLifeAcpTools({ sourceChatId: "hub", deviceContext: locked } as never)).sort()).toEqual([...LOCKED_TOOL_NAMES].sort())
    const unlocked = Object.keys(createLifeAcpTools({ sourceChatId: "hub", deviceContext: { ...locked, locked: false } } as never))
    expect(unlocked).toEqual(expect.arrayContaining(["people", "liabilities", "notes", "workspaces"].filter((n) => unlocked.includes(n))))
    expect(unlocked.length).toBeGreaterThan(LOCKED_TOOL_NAMES.length)
    const server = await createGoraLifeMcpServer({ sourceChatId: "hub", deviceContext: locked } as never) as unknown as { instance?: { _registeredTools?: Record<string, unknown> } }
    const registered = server.instance?._registeredTools
    expect(registered).toBeTruthy()
    expect(Object.keys(registered!).sort()).toEqual([...LOCKED_TOOL_NAMES].sort())
  })
})
