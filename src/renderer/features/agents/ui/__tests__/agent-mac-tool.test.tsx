// @vitest-environment jsdom
import React, { act } from "react"
import { Provider, createStore } from "jotai"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../../mentions", () => ({ useFileOpen: () => vi.fn() }))
vi.mock("../../../dock/use-dock", () => ({ useDock: () => ({ isShown: () => false, openPanel: vi.fn() }) }))

import { TooltipProvider } from "../../../../components/ui/tooltip"
import { describeMacTool, macErrorLine, macOperationText, macToolKind, parseMacToolError } from "../agent-mac-tool"
import { buildToolDetails } from "../agent-tool-details-data"
import { parseMcpToolType } from "../agent-tool-registry"
import { ToolRow } from "../agent-tool-row"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// The incident: a 1 h terminal grant, the owner's «Стоп», then a command with a bare code.
const REQUEST = "tool-mcp__acp-ai-sdk-tools__mac_request_access"
const COMMAND = "tool-mcp__gora-subagents__mac_command"
const text = (value: unknown) => [{ type: "text", text: JSON.stringify(value) }]
const requestInput = { scopes: ["terminal"], intent: "Запустить тесты проекта", requestedDurationMs: 3_600_000 }
const granted = { type: REQUEST, state: "output-available", input: requestInput, output: text({ decision: "approved", grantId: "grt-AbC123", deviceId: "macexec-9f2", scopes: ["terminal"], deadlineAt: 1_795_000_000_000, standing: false }) }
const denied = { type: REQUEST, state: "output-available", input: requestInput, output: text({ decision: "denied", reasonCode: "OWNER_DENIED" }) }
const commandInput = { grantId: "grt-AbC123", command: { op: "terminal.spawn", args: { argv: ["/bin/zsh", "-lc", "npm test"], cwd: "/Users/owner/app" } } }
const stopped = { type: COMMAND, state: "output-error", input: commandInput, errorText: "NO_ACTIVE_GRANT/REVOKED: Доступ к Mac остановлен владельцем (Стоп). Не повторяй действие без нового разрешения; спроси владельца, если доступ нужен." }
const bare = { type: COMMAND, state: "output-error", input: commandInput, errorText: "NO_ACTIVE_GRANT" }

describe("which part is a Mac tool", () => {
  it("is known by its name under any transport, and by its arguments when the MCP name is opaque", () => {
    expect(macToolKind(granted, parseMcpToolType(REQUEST)!)).toBe("request")
    expect(macToolKind({ type: "tool-mac_command", input: {} })).toBe("command")
    expect(macToolKind({ type: "tool-mcp__gora-subagents__mac_status" })).toBe("status")
    expect(macToolKind({ type: "tool-MCP: tool", input: commandInput }, true)).toBe("command")
    expect(macToolKind({ type: "tool-MCP: tool", input: requestInput }, true)).toBe("request")
    // Not a Mac tool: another tool with similar arguments and no MCP context, and ordinary tools.
    expect(macToolKind({ type: "tool-Something", input: requestInput })).toBeNull()
    expect(macToolKind({ type: "tool-Bash", input: { command: "ls" } })).toBeNull()
    expect(macToolKind({ type: "tool-mcp__gora-life__project_tasks", input: { action: "list" } }, parseMcpToolType("tool-mcp__gora-life__project_tasks")!)).toBeNull()
  })
})

describe("the words of a Mac tool call", () => {
  it("a request reads «Запросил доступ к Mac: Терминал на 1 ч — выдан», or «— отказано»", () => {
    expect(describeMacTool(granted, "request", false)).toMatchObject({ verb: "Запросил доступ к Mac", target: "Терминал на 1 ч — выдан", error: "" })
    expect(describeMacTool(granted, "request", false).lines[0]).toBe("Зачем: Запустить тесты проекта")
    expect(describeMacTool(granted, "request", false).lines[1]).toMatch(/^Действует до \d\d:\d\d$/)
    expect(describeMacTool(denied, "request", false).target).toBe("Терминал на 1 ч — отказано")
    expect(describeMacTool({ ...granted, output: text({ pending: true, id: "req-1" }) }, "request", false).target).toBe("Терминал на 1 ч — ждём ответа владельца")
    expect(describeMacTool({ ...granted, state: "input-available", output: undefined }, "request", true)).toMatchObject({ verb: "Запрашивает доступ к Mac", target: "Терминал на 1 ч" })
    expect(describeMacTool({ ...granted, output: text({ decision: "approved", standing: true, scopes: ["terminal"] }) }, "request", false).target).toBe("Терминал на 1 ч — выдан (постоянный доступ)")
  })

  it("a command reads «Mac · Терминал» and the command line; other operations are named in words", () => {
    expect(describeMacTool({ type: COMMAND, state: "output-available", input: commandInput, output: text({ outcome: "success", data: { stdout: "ok" } }) }, "command", false)).toMatchObject({ verb: "Mac · Терминал", target: "npm test", error: "" })
    expect(macOperationText("files.write", { path: "/Users/owner/notes.txt", content: "c2VjcmV0" })).toBe("запись: /Users/owner/notes.txt")
    expect(macOperationText("browser.navigate", { url: "https://example.com" })).toBe("страница: https://example.com")
    expect(macOperationText("ui.type", { text: "my password", bundleId: "com.apple.Notes" })).toBe("ввод текста: com.apple.Notes")
    expect(macOperationText("ui.screenshot", {})).toBe("снимок экрана")
  })

  it("errors read as a short line for the owner, by the ledger's reason when there is one", () => {
    expect(parseMacToolError(stopped.errorText)).toMatchObject({ code: "NO_ACTIVE_GRANT", reason: "REVOKED" })
    expect(describeMacTool(stopped, "command", false)).toMatchObject({ target: "npm test — Доступ остановлен владельцем", error: "Доступ остановлен владельцем" })
    expect(describeMacTool(bare, "command", false).error).toBe("Действующего доступа к Mac нет")
    expect(macErrorLine({ code: "NO_ACTIVE_GRANT", reason: "EXPIRED" })).toBe("Срок доступа истёк")
    expect(macErrorLine({ code: "MAC_DISCONNECTED", reason: "" })).toBe("Mac не на связи")
    expect(macErrorLine({ code: "GRANT_CONTEXT_CHANGED", reason: "" })).toBe("Доступ выдан другой задаче")
    expect(macErrorLine({ code: "DELEGATION_REQUIRED", reason: "" })).toBe("Доступ не передан этому помощнику")
    expect(macErrorLine({ code: "WHO_KNOWS", reason: "" })).toBe("Действие на Mac не выполнено (WHO_KNOWS)")
    // The Mac's own refusal arrives as a result with a code.
    expect(describeMacTool({ type: COMMAND, state: "output-available", input: commandInput, output: text({ outcome: "rejected", code: "GRANT_REVOKED" }) }, "command", false).error).toBe("Доступ остановлен владельцем")
  })

  it("an environment variable in a text is never taken for the error code (the card said «(PIP_INDEX_URL)»)", () => {
    expect(parseMacToolError("Command output: PIP_INDEX_URL=https://pypi.example/simple pip install requests")).toBeNull()
    expect(parseMacToolError("export HTTP_PROXY=x && PIP_INDEX_URL: set")).toBeNull()
    const noisy = { type: COMMAND, state: "output-error", input: commandInput, errorText: "The shell printed PIP_INDEX_URL=https://pypi.example/simple and stopped" }
    expect(describeMacTool(noisy, "command", false).error).toBe("")
    // The tools' own codes are still found: first in the text, wrapped by a transport prefix, or as a known code anywhere.
    expect(parseMacToolError("MAC_DISCONNECTED: Mac не на связи")).toMatchObject({ code: "MAC_DISCONNECTED" })
    expect(parseMacToolError("Error: NO_ACTIVE_GRANT/EXPIRED: Срок")).toMatchObject({ code: "NO_ACTIVE_GRANT", reason: "EXPIRED" })
    expect(parseMacToolError("MCP error -32000: GRANT_REVOKED")).toMatchObject({ code: "GRANT_REVOKED" })
    expect(parseMacToolError("tool failed with GRANT_EXPIRED here")).toMatchObject({ code: "GRANT_EXPIRED" })
  })

  it("a policy refusal names the rule in plain words, and a command Gora stopped says why", () => {
    const refused = (rule?: string) => ({ type: COMMAND, state: "output-available", input: commandInput, output: text({ outcome: "error", code: "PERSISTENCE_REJECTED", data: { ok: false, code: "PERSISTENCE_REJECTED", ...(rule ? { rule } : {}) } }) })
    expect(describeMacTool(refused("detached-job"), "command", false).error).toBe("Отклонено: nohup, setsid или disown отрывают процесс от задачи")
    expect(describeMacTool(refused("launch-service"), "command", false).error).toBe("Отклонено: команда ставит службу автозапуска")
    expect(describeMacTool(refused(), "command", false).error).toBe("Автозапуск и фоновые задачи запрещены")
    const stoppedBy = (stopReason: string, limitMs?: number) => ({ type: COMMAND, state: "output-available", input: commandInput, output: text({ outcome: "error", data: { outcome: "error", exitCode: 143, stopReason, ...(limitMs ? { limitMs } : {}) } }) })
    expect(describeMacTool(stoppedBy("time-limit", 3_600_000), "command", false).error).toBe("Остановлено по лимиту 60 мин")
    expect(describeMacTool(stoppedBy("run-cancelled"), "command", false).error).toBe("Остановлено: ход агента отменён")
    expect(describeMacTool(stoppedBy("access-ended"), "command", false).error).toBe("Остановлено: доступ к Mac закрылся")
    // A plain failed command (exit code 1, nothing stopped it) has no line of this kind.
    expect(describeMacTool({ type: COMMAND, state: "output-available", input: commandInput, output: text({ outcome: "error", data: { outcome: "error", exitCode: 1 } }) }, "command", false).error).toBe("")
  })

  it("the details carry the plain lines; other tools have none", () => {
    expect(buildToolDetails(stopped, { mcp: true }).plain).toEqual({ lines: [], error: "Доступ остановлен владельцем" })
    expect(buildToolDetails({ type: "tool-Bash", state: "output-available", input: { command: "ls" }, output: "a" }).plain).toBeNull()
  })
})

describe("the card in the chat", () => {
  let root: Root | null = null, host: HTMLDivElement
  beforeEach(() => { host = document.createElement("div"); document.body.appendChild(host) })
  afterEach(async () => { await act(async () => root?.unmount()); root = null; document.body.innerHTML = "" })
  async function show(part: any) {
    root = createRoot(host)
    await act(async () => { root!.render(<Provider store={createStore()}><TooltipProvider><ToolRow part={part} mcpInfo={parseMcpToolType(part.type)!} chatStatus="ready" /></TooltipProvider></Provider>) })
  }
  const row = () => host.querySelector<HTMLElement>("[data-tool-row]")!

  it("a granted request is one plain line, with no ids, epoch times or JSON on it", async () => {
    await show(granted)
    expect(row().textContent).toContain("Запросил доступ к Mac")
    expect(row().textContent).toContain("Терминал на 1 ч — выдан")
    for (const noise of ["Действие в Gora", "grt-", "macexec-", "3600000", "deadlineAt", "standing", "{"]) expect(row().textContent).not.toContain(noise)
  })

  it("opened, it says why in words and keeps the raw call behind a closed «Подробнее»", async () => {
    await show(granted)
    await act(async () => row().click())
    const details = host.querySelector<HTMLElement>("[data-tool-details]")!
    expect(details.querySelector("[data-tool-plain]")!.textContent).toContain("Зачем: Запустить тесты проекта")
    const raw = details.querySelector<HTMLDetailsElement>("details[data-tool-raw]")!
    expect(raw.open).toBe(false)
    expect(raw.querySelector("summary")!.textContent).toBe("Подробнее")
    expect(raw.textContent).toContain("grt-AbC123")
    expect(raw.textContent).toContain("requestedDurationMs")
  })

  it("the command after «Стоп» is an error row that says the owner stopped access", async () => {
    await show(stopped)
    expect(row().dataset.status).toBe("error")
    expect(row().textContent).toContain("Mac · Терминал")
    expect(row().textContent).toContain("Доступ остановлен владельцем")
    expect(row().textContent).not.toContain("NO_ACTIVE_GRANT")
    await act(async () => row().click())
    expect(host.querySelector("[data-tool-plain] > .text-negative")!.textContent).toBe("Доступ остановлен владельцем")
  })
})

describe("services the agent left running", () => {
  const call = (op: string, args: object, output: object, extra: object = {}) => ({ type: COMMAND, state: "output-available", input: { grantId: "grt-AbC123", command: { op, args } }, output: text(output), ...extra })
  it("a started service reads «Запущено на Mac: имя · порт N» on one line, a stopped one «Остановлено: имя — причина»", () => {
    const started = call("service.start", { name: "Dev server", argv: ["/bin/zsh", "-lc", "npm run dev"], port: 8090 }, { outcome: "success", data: { serviceId: "svc-aaaaaaaaaaaa", name: "Dev server", port: 8090, pid: 4242 } })
    const row = describeMacTool(started, "command", false)
    expect(`${row.verb}: ${row.target}`).toBe("Запущено на Mac: Dev server · порт 8090")
    expect(row.error).toBe("")
    const noPort = describeMacTool(call("service.start", { name: "Watcher", argv: ["x"] }, { outcome: "success", data: { name: "Watcher" } }), "command", false)
    expect(`${noPort.verb}: ${noPort.target}`).toBe("Запущено на Mac: Watcher")
    for (const [reason, words] of [["owner-stop", "остановлено вами"], ["agent-stop", "по просьбе агента"], ["access-ended", "доступ к Mac закрылся"], ["app-quit", "Gora закрыта"]] as const) {
      const stoppedRow = describeMacTool(call("service.stop", { serviceId: "svc-aaaaaaaaaaaa" }, { outcome: "success", data: { name: "Dev server", state: "stopped", stopReason: reason } }), "command", false)
      expect(`${stoppedRow.verb}: ${stoppedRow.target}`).toBe(`Остановлено: Dev server — ${words}`)
    }
  })
  it("a refused start says why in plain words, not a bare code", () => {
    const limit = describeMacTool(call("service.start", { name: "x", argv: ["x"] }, { outcome: "error", code: "SERVICE_LIMIT" }), "command", false)
    expect(limit.error).toBe("Уже запущено максимум служб")
    const failed = describeMacTool(call("service.start", { name: "x", argv: ["x"] }, { outcome: "error", code: "SERVICE_FAILED" }), "command", false)
    expect(failed.error).toBe("Служба не запустилась: процесс сразу завершился")
    expect(macOperationText("service.start", { name: "Dev server", port: 8090 })).toBe("Dev server · порт 8090")
    expect(macOperationText("service.list", {})).toBe("что запущено")
  })
})

