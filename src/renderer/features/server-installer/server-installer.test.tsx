// @vitest-environment jsdom
import React, { act } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { InstallSnapshot, InstallStepId } from "../../../shared/server-installer"
import { evaluateHost, parseProbe } from "../../../shared/server-installer"

vi.mock("../../lib/i18n", async () => {
  const { createTranslator } = await import("../../../shared/i18n")
  const { catalogs } = await import("../../../shared/i18n/catalogs")
  const translate = createTranslator(catalogs)
  return { useT: () => (key: string, params?: Record<string, string | number>) => translate("ru", key, params) }
})
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock("../../components/ui/logo", () => ({ Logo: () => null }))
vi.mock("../../lib/trpc", () => ({ trpcClient: {} }))
vi.mock("motion/react", () => import("../../lib/__tests__/motion-test-double").then((m) => m.motionModule))

import { click, mountHost, typeInto } from "../studio/studio-test-dom"
import type { InstallerApi } from "./installer-api"
import { ServerInstaller } from "./server-installer"
import { ServerInstallerFlow } from "./server-installer-dialog"
import { WizardShell } from "../onboarding/wizard-shell"
import { formatGb } from "../../lib/format-gb"
import { AUTO_RETRY_CODES, appendTech, buildLogModel, checkRows, currentAction, defaultOptions, describeFailure, describeInstallerError, downloadedMb, failureActions, firstStop, pickConnectHost, stageOf, validAccess } from "./installer-model"
import { createTranslator, type Params, type Translate } from "../../../shared/i18n"
import { catalogs } from "../../../shared/i18n/catalogs"

const PROBE = "os_id=ubuntu\nos_version=24.04\nos_name=Ubuntu 24.04\narch=x86_64\ncpus=4\nmem_mb=7900\ndisk_free_gb=71\nvirt=kvm\ncontainer=none\nsystemd=1\ncgroup2=1\ninternet=1\ndocker=0\nbusy_ports=80 443\ngora_installed=0\nreboot_required=1\nsleep_possible=1\nssh_port=22\n"
const facts = parseProbe(PROBE, { isRoot: true, sudoOk: false })
const snap = (patch: Partial<InstallSnapshot> = {}): InstallSnapshot => ({
  phase: "ready", target: { host: "203.0.113.10", port: 22, user: "root", mode: "rent" }, steps: [], logTail: [], facts,
  evaluation: evaluateHost(facts, { own: false }), connectHosts: [{ kind: "ssh", host: "203.0.113.10" }], ...patch,
})

let dom: ReturnType<typeof mountHost>
let push: (s: InstallSnapshot) => void
let api: { [K in keyof InstallerApi]: ReturnType<typeof vi.fn> } & InstallerApi
const q = (selector: string) => dom.host.querySelector(selector) as HTMLElement | null
const text = () => dom.host.textContent ?? ""
const button = (label: string) => Array.from(dom.host.querySelectorAll("button")).find((b) => b.textContent?.includes(label)) as HTMLButtonElement | undefined
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })

function makeApi(): typeof api {
  push = () => undefined
  const base: Record<string, unknown> = {
    config: async () => ({ imageConfigured: true, image: { origin: "connected", ref: "gora-server:1.2" }, phonePairingConfigured: true }),
    snapshot: async () => snap(),
    watch: (cb: (s: InstallSnapshot) => void) => { push = cb; return () => undefined },
    discover: async () => [],
    reach: async () => "ok",
    wake: async () => ({ sent: true }),
    localTailscale: async () => "absent",
    scanHostKey: async () => ({ fingerprints: ["SHA256:abcDEF123"], changed: false }),
    confirmHostKey: async () => ({}),
    authorize: async () => snap(),
    start: async () => snap({ phase: "running" }),
    connectExisting: async () => snap({ phase: "running" }),
    retry: async () => snap(),
    skip: async () => snap(),
    cancel: async () => ({}),
    reboot: async () => ({}),
    rollback: async () => snap(),
    fullLog: async () => ["line"],
    resumeInfo: async () => null,
    resume: async () => snap(),
    discardResume: async () => ({}),
    reset: async () => ({}),
    pickKeyFile: async () => ({ path: "/home/me/.ssh/id_ed25519" }),
    pickImageFile: async () => ({ path: "/Users/me/Downloads/gora-server.tar.gz" }),
    connectOwner: async () => ({ restartRequired: true }),
    restart: async () => ({}),
    openExternal: () => undefined,
  }
  for (const key of Object.keys(base)) base[key] = vi.fn(base[key] as (...args: never[]) => unknown)
  return base as unknown as typeof api
}

beforeEach(() => { dom = mountHost(); api = makeApi() })
afterEach(() => { vi.useRealTimers(); dom.unmount(); document.body.innerHTML = "" })

const hostInput = () => dom.host.querySelector('input[placeholder^="например"]') as HTMLInputElement
const passwordInput = () => dom.host.querySelector('input[type="password"]') as HTMLInputElement
const connectButton = () => q("[data-connect]") as HTMLButtonElement

const show = (node: React.ReactNode) => dom.render(node)
const installer = (props: Partial<React.ComponentProps<typeof ServerInstaller>> = {}) => <ServerInstaller mode="rent" api={api} pace={0} {...props} />

/** Rent: «Письмо пришло», address and password typed, «Подключиться». */
async function toConnect(mode: "rent" | "own" = "rent", props: Partial<React.ComponentProps<typeof ServerInstaller>> = {}) {
  await show(installer({ mode, ...props }))
  await flush()
  if (mode === "rent") await click(q("[data-have-server]"))
  else await click(q("[data-manual]"))
  await typeInto(hostInput(), mode === "rent" ? "203.0.113.10" : "192.168.1.70")
  if (mode === "own") {
    await click(button("Логин не root"))
    await typeInto(dom.host.querySelector('input[placeholder="root"]') as HTMLInputElement, "me")
  }
  await typeInto(passwordInput(), "s3cret-pw")
  await click(connectButton())
  await flush()
}

async function toInstallScreen(props: Partial<React.ComponentProps<typeof ServerInstaller>> = {}) {
  await toConnect("rent", props)
  await click(q("[data-install]"))
  await flush()
}

const steps = (statuses: string[], ids: string[] = ["apt", "docker", "image", "compose"], extra: Partial<InstallSnapshot> = {}) =>
  snap({ phase: "running", steps: ids.map((id, i) => ({ id: id as never, status: (statuses[i] ?? "pending") as never })), ...extra })

describe("rent: the screens", () => {
  it("«Арендуйте сервер»: three numbered steps, the price, a partner button that opens the system browser, the other hostings behind «Другой хостинг»", async () => {
    await show(installer())
    await flush()
    expect(text()).toContain("Арендуйте сервер")
    expect(text()).toContain("около 900 ₽ в месяц, оплата картой")
    expect(text()).toContain("Откройте сайт хостинга")
    expect(text()).toContain("Закажите сервер, как на картинке справа")
    expect(text()).toContain("память не меньше 8 ГБ, диск не меньше 80 ГБ")
    expect(text()).toContain("Дождитесь письма")
    expect(text()).toContain("Gora получает небольшую комиссию")
    await click(q('[data-testid="partner-links"] [data-partner]'))
    expect(api.openExternal).toHaveBeenCalledTimes(1)
    expect(String(api.openExternal.mock.calls[0][0])).toMatch(/^https:\/\//)
    expect(q('[data-partner="hetzner"]')).toBeNull()
    await click(button("Другой хостинг"))
    expect(q('[data-partner="hetzner"]')).not.toBeNull()
    expect(q('[data-testid="partner-links"]')?.textContent).toMatch(/оплата из РФ/)
    expect(q('[data-testid="partner-links"]')?.textContent).toMatch(/международный/)
    await click(q('[data-partner="hetzner"]'))
    expect(api.openExternal).toHaveBeenCalledTimes(2)
  })

  it("a team is told the bigger plan: 16 ГБ and 160 ГБ", async () => {
    await show(installer({ audience: "team" }))
    await flush()
    expect(text()).toContain("около 1 800 ₽ в месяц")
    expect(text()).toContain("память не меньше 16 ГБ, диск не меньше 160 ГБ")
  })

  it("the spec can be copied; «Пропустить этот шаг» is for someone who already has a server", async () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true })
    await show(installer())
    await flush()
    await click(q("[data-copy-spec]"))
    expect(writeText).toHaveBeenCalledWith("Ubuntu 24.04, 8 ГБ, 80 ГБ")
    await click(button("Пропустить этот шаг"))
    expect(text()).toContain("Подключите сервер")
  })

  it("«Подключите сервер»: address and password, the password stays hidden and is never kept after it is sent", async () => {
    await show(installer())
    await flush()
    await click(q("[data-have-server]"))
    expect(text()).toContain("Скопируйте адрес и пароль из письма хостинга.")
    expect(text()).toContain("Пароль нужен один раз, чтобы установить Gora")
    expect(passwordInput().type).toBe("password")
    await click(q("[data-eye]"))
    expect((dom.host.querySelector('input[placeholder^="например"]') as HTMLInputElement).type).toBe("text")
    expect(text()).toContain("В письме другой логин или файл-ключ?")
  })

  it("«Вставить» takes the password from the clipboard, spaces trimmed", async () => {
    Object.defineProperty(navigator, "clipboard", { value: { readText: async () => "  x7Kp-29fQ-mTz4 " }, configurable: true })
    await show(installer())
    await flush()
    await click(q("[data-have-server]"))
    await click(q("[data-paste]"))
    await flush()
    expect((dom.host.querySelector("input.pr-\\[128px\\]") as HTMLInputElement).value).toBe("x7Kp-29fQ-mTz4")
  })

  it("a server seen for the first time is remembered without a question: the password goes on only after the key is confirmed", async () => {
    await toConnect()
    expect(api.scanHostKey).toHaveBeenCalledWith({ host: "203.0.113.10", port: 22, user: "root", mode: "rent" })
    expect(api.confirmHostKey).toHaveBeenCalledWith({ reinstalled: false })
    expect(api.authorize).toHaveBeenCalledWith({ mode: "password", password: "s3cret-pw" })
    expect(api.confirmHostKey.mock.invocationCallOrder[0]).toBeLessThan(api.authorize.mock.invocationCallOrder[0])
    expect(text()).toContain("Сервер подходит")
    // the fingerprint is not a screen of its own, it is a line for specialists under the protection settings
    expect(text()).not.toContain("Это ваш сервер?")
  })

  it("a wrong password: what happened, in the field, with the password field emptied and a hint how to reset it", async () => {
    api.authorize.mockRejectedValueOnce({ message: "x", data: { cause: "auth" } })
    await toConnect()
    expect(text()).toContain("Сервер не принял пароль. Скопируйте его из письма ещё раз — целиком.")
    expect(q('[role="alert"]')?.textContent).toContain("Сервер не принял пароль")
    expect(passwordInput().value).toBe("")
    expect(passwordInput().getAttribute("aria-invalid")).toBe("true")
    expect(text()).not.toContain("Пароль нужен один раз")
    expect(text()).not.toContain("На сайте хостинга откройте свой сервер")
    await click(q("[data-reset]"))
    expect(text()).toContain("найдите «Сбросить пароль»")
  })

  it("an unreachable address is told under the address, not under the password", async () => {
    api.scanHostKey.mockRejectedValueOnce({ message: "x", data: { cause: "timeout" } })
    await toConnect()
    expect(text()).toContain("Сервер не отвечает. Проверьте адрес и что сервер включён.")
    expect(hostInput().closest("label")?.getAttribute("data-invalid")).toBe("true")
    expect(passwordInput().closest("label")?.getAttribute("data-invalid")).toBeNull()
    expect(api.authorize).not.toHaveBeenCalled()
  })

  it("a server that changed since last time stops hard and needs «Сервер переустанавливали»", async () => {
    api.scanHostKey.mockResolvedValueOnce({ fingerprints: ["SHA256:new"], changed: true })
    await toConnect()
    expect(text()).toContain("Сервер изменился с прошлого раза")
    expect(text()).toContain("По адресу 203.0.113.10 отвечает не тот сервер, что раньше")
    expect(text()).toContain("Вы или хостинг переустанавливали сервер? Если нет — не подключайтесь")
    expect(api.authorize).not.toHaveBeenCalled()
    expect(api.confirmHostKey).not.toHaveBeenCalled()
    // the fingerprint is for specialists only
    expect(q('[data-testid="fingerprint"]')).toBeNull()
    await click(button("Для специалистов"))
    expect(q('[data-testid="fingerprint"]')?.textContent).toBe("SHA256:new")
    await click(button("Сервер переустанавливали — подключиться"))
    await flush()
    expect(api.confirmHostKey).toHaveBeenCalledWith({ reinstalled: true })
    expect(api.authorize).toHaveBeenCalledWith({ mode: "password", password: "s3cret-pw" })
  })

  it("«Не подключаться» goes back to the form and sends nothing", async () => {
    api.scanHostKey.mockResolvedValueOnce({ fingerprints: ["SHA256:new"], changed: true })
    await toConnect()
    await click(q("[data-stay]"))
    expect(text()).toContain("Подключите сервер")
    expect(api.confirmHostKey).not.toHaveBeenCalled()
    expect(api.reset).toHaveBeenCalled()
  })
})

describe("the check", () => {
  it("shows plain rows, verdict first, then «Сервер подходит» with one button and the protection settings closed", async () => {
    await toConnect()
    const list = q('[data-testid="check-list"]')!.textContent!
    expect(list).toContain("Система сервера")
    expect(list).toContain("подходит · Ubuntu 24.04")
    expect(list).toContain("Память")
    expect(list).toContain("хватит · 8 ГБ")
    expect(list).not.toContain("7.7")
    expect(list).toContain("Место на диске")
    expect(list).toContain("Интернет")
    expect(list).toContain("на сервере уже есть другие сервисы")
    expect(text()).toContain("Всё готово к установке. Дальше Gora всё сделает сама.")
    expect(text()).toContain("Займёт 5–15 минут")
    expect(text()).not.toContain("Обновить систему сервера")
    await click(button("Настройки защиты"))
    expect(text()).toContain("Обновить систему сервера")
    expect(text()).toContain("После установки запретить вход по паролю")
    expect(text()).toContain("SHA256:abcDEF123")
    expect(q('[data-testid="remote-access"]')).not.toBeNull()
    expect(dom.host.querySelectorAll('input[type="radio"]').length).toBe(0)
    expect(dom.host.querySelectorAll('[data-testid="remote-access"] [role="radio"]').length).toBe(4)
  })

  it("the rows appear one after another and the verdict waits for the last one", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    await show(installer({ pace: 400 }))
    await flush()
    await click(q("[data-have-server]"))
    await typeInto(hostInput(), "203.0.113.10")
    await typeInto(passwordInput(), "pw")
    await click(connectButton())
    await flush()
    expect(text()).toContain("Идёт проверка сервера…")
    await act(async () => { vi.advanceTimersByTime(950) })
    expect(dom.host.querySelectorAll("[data-row-state='ok']").length).toBeGreaterThan(0)
    expect(text()).toContain("Идёт проверка сервера…")
    await act(async () => { vi.advanceTimersByTime(4000) })
    expect(text()).toContain("Сервер подходит")
  })

  it("installs with the defaults of a rented server", async () => {
    await toInstallScreen()
    expect(api.start).toHaveBeenCalledWith({ upgradePackages: true, firewall: true, disablePasswordLogin: false, keepAwake: false, remoteAccess: "none" })
    expect(text()).toContain("Gora устанавливается")
  })

  it("not enough memory: what happened, one sentence of what to do, one button, and the other rows folded away", async () => {
    const weak = parseProbe(PROBE.replace("mem_mb=7900", "mem_mb=1000"), { isRoot: true, sudoOk: false })
    api.authorize.mockResolvedValueOnce(snap({ facts: weak, evaluation: evaluateHost(weak, { own: false }) }))
    await toConnect()
    expect(text()).toContain("Серверу не хватает памяти")
    expect(text()).toContain("На сервере 1 ГБ памяти — для Gora этого мало.")
    expect(text()).toContain("выберите для этого сервера тариф с памятью 8 ГБ и нажмите «Проверить снова»")
    expect(text()).toContain("Остальное подходит: система, диск, интернет")
    expect(button("Установить Gora")).toBeUndefined()
    await click(q("[data-recheck]"))
    await flush()
    // the password is not kept: the form comes back with the address and says so
    expect(text()).toContain("Пароль нужен ещё раз: Gora его не сохраняет.")
    expect(passwordInput().value).toBe("")
    expect(hostInput().value).toBe("203.0.113.10")
  })

  it("another reason to stop (a Mac): the reason in words, and a way back", async () => {
    const mac = { ...facts, os: "macos" as const }
    api.authorize.mockResolvedValueOnce(snap({ facts: mac, evaluation: evaluateHost(mac, { own: false }) }))
    await toConnect()
    expect(text()).toContain("Сервер не подходит")
    expect(text()).toContain("Это Mac. Установка по SSH поддерживает только Linux.")
    expect(button("Установить Gora")).toBeUndefined()
    await click(q("[data-bad-back]"))
    expect(api.reset).toHaveBeenCalled()
    expect(text()).toContain("Арендуйте сервер")
  })

  it("Gora already on the machine: connect to it, never install over it", async () => {
    const installed = { ...facts, goraInstalled: true }
    api.authorize.mockResolvedValueOnce(snap({ facts: installed, evaluation: evaluateHost(installed, { own: true }) }))
    await toConnect("own")
    expect(q('[data-testid="already-installed"]')).not.toBeNull()
    expect(text()).toContain("Поверх данных Gora не ставится никогда")
    expect(button("Установить Gora")).toBeUndefined()
    await click(q("[data-connect-existing]"))
    expect(api.connectExisting).toHaveBeenCalled()
  })

  it("names the image source in the protection settings: this build, the connected server, the registry", async () => {
    await toConnect()
    await click(button("Настройки защиты"))
    expect(text()).toContain("Gora для сервера: с вашего сервера Gora · gora-server:1.2")
    expect(q("[data-install]")?.hasAttribute("disabled")).toBe(false)
  })

  it("without any image a block under the rows asks for a file and Install is closed", async () => {
    api.config.mockResolvedValue({ imageConfigured: false, image: { origin: "none", ref: null }, phonePairingConfigured: false })
    await toConnect()
    expect(q('[data-testid="image-source"][data-needed="true"]')).not.toBeNull()
    expect(text()).toContain("Gora не нашла, что загружать на сервер. Выберите файл:")
    expect(text()).toContain("Нужен файл Gora для сервера")
    expect(q("[data-install]")?.hasAttribute("disabled")).toBe(true)
  })

  it("a picked image file or a typed registry reference becomes the source and travels with the install", async () => {
    api.config.mockImplementation(async (request?: { kind: string; path?: string; ref?: string }) =>
      request?.kind === "file" ? { imageConfigured: true, image: { origin: "file", ref: "gora-server:imported", fileName: "gora-server.tar.gz" }, phonePairingConfigured: false }
      : request?.kind === "registry" ? { imageConfigured: true, image: { origin: "custom-registry", ref: request.ref }, phonePairingConfigured: false }
      : { imageConfigured: false, image: { origin: "none", ref: null }, phonePairingConfigured: false })
    await toConnect()
    await click(button("Выбрать файл…"))
    await flush()
    expect(api.config).toHaveBeenLastCalledWith({ kind: "file", path: "/Users/me/Downloads/gora-server.tar.gz" })
    await click(q("[data-install]"))
    await flush()
    expect(api.start).toHaveBeenLastCalledWith(expect.any(Object), { kind: "file", path: "/Users/me/Downloads/gora-server.tar.gz" })
  })

  it("a registry reference is validated before it can be used", async () => {
    api.config.mockImplementation(async (request?: { kind: string; ref?: string }) =>
      request?.kind === "registry" ? { imageConfigured: true, image: { origin: "custom-registry", ref: request.ref }, phonePairingConfigured: false }
      : { imageConfigured: false, image: { origin: "none", ref: null }, phonePairingConfigured: false })
    await toConnect()
    await click(button("или ссылка на реестр"))
    expect(button("Использовать")?.disabled).toBe(true)
    await typeInto(dom.host.querySelector('input[placeholder^="registry.example.com"]') as HTMLInputElement, "ghcr.io/acme/gora-server:1")
    await click(button("Использовать"))
    await flush()
    await click(button("Настройки защиты"))
    expect(text()).toContain("Gora для сервера: из реестра · ghcr.io/acme/gora-server:1")
  })
})

describe("the installation", () => {
  it("shows what Gora is doing in a sentence, the stage, three calm notes, and the live log in five stages", async () => {
    await toInstallScreen()
    await act(async () => push(steps(["done", "done", "running", "pending"], undefined, { logTail: ["Downloading the image gora-server:1: 412 MB"] })))
    // the engine reports megabytes only: a percentage against the known size of the image
    expect(q("[data-now]")?.textContent).toBe("Gora загружается на сервер — 1,4 ГБ · 29%")
    expect(q('[data-testid="install-now"]')?.textContent).toContain("Загрузка Gora — этап 2 из 5")
    expect(text()).toContain("Окно можно свернуть")
    expect(text()).toContain("Не выключайте компьютер и интернет")
    expect(text()).toContain("Ноутбук уснул или окно закрылось?")
    const log = q('[data-testid="install-log-inline"]')!
    expect(log.textContent).toContain("Что происходит на сервере")
    for (const stage of ["Подготовка сервера", "Загрузка Gora", "Запуск Gora", "Защита сервера", "Подключение этого компьютера"]) expect(log.textContent).toContain(stage)
    expect(log.textContent).toContain("Система сервера обновлена")
    expect(log.textContent).toContain("Программа для запуска Gora поставлена")
    expect(log.textContent).not.toContain("Docker поставлен")
    expect(log.textContent).toContain("Gora загружается на сервер — 1,4 ГБ · 29%")
    expect(q('[data-stage="download"]')?.getAttribute("data-state")).toBe("run")
    expect(q('[data-stage="prepare"]')?.getAttribute("data-state")).toBe("done")
    // raw lines only behind «Показать команды», under the sentence of their step, with a time, and never the engine's own lines
    expect(q("[data-log-tech-line]")).toBeNull()
    await click(q('[aria-label="Ещё"]'))
    await click(q("[data-log-tech]"))
    expect(q("[data-log-raw]")).toBeNull()
    const raw = q('[data-line="image"] [data-log-tech-line]')
    expect(raw?.textContent).toMatch(/^\d\d:\d\d:\d\d · Downloading the image gora-server:1: 412 MB$/)
    expect(log.textContent).not.toMatch(/\[\w+\] running/)
  })

  it("one progress signal: the bar under the title", async () => {
    await toInstallScreen()
    await act(async () => push(steps(["done", "running"], ["docker", "user"])))
    expect(dom.host.querySelectorAll('[role="progressbar"]').length).toBe(1)
    expect(q('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("50")
  })

  it("a download that broke: what happened, why it is not the person's fault, one button; Gora retries by itself after a count", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    await toInstallScreen()
    await act(async () => push(steps(["done", "done", "failed", "pending"], undefined, { phase: "failed", error: { code: "image-download", message: "unexpected EOF" } })))
    expect(q("h1")?.textContent).toBe("Загрузка прервалась")
    const failure = q('[data-testid="install-failure"]')!.textContent!
    expect(text()).toContain("Вы ни при чём: у сервера на минуту пропал интернет. Всё, что уже сделано, сохранено.")
    expect(failure).toContain("Нажмите «Попробовать ещё раз» — установка продолжится с того же места.")
    expect(q("[data-retry]")?.textContent).toContain("Попробовать ещё раз")
    expect(q("[data-auto-retry]")?.textContent).toBe("Gora попробует сама через 30 с.")
    // the log on the same screen marks the line red
    expect(q('[data-testid="install-log-inline"] [data-status="fail"]')).not.toBeNull()
    await act(async () => { vi.advanceTimersByTime(5000) })
    expect(q("[data-auto-retry]")?.textContent).toBe("Gora попробует сама через 25 с.")
    await act(async () => { vi.advanceTimersByTime(25_000) })
    expect(api.retry).toHaveBeenCalledTimes(1)
  })

  it("«Попробовать ещё раз» retries at once", async () => {
    await toInstallScreen()
    await act(async () => push(steps(["done", "done", "failed", "pending"], undefined, { phase: "failed", error: { code: "image-verify", message: "digest mismatch" } })))
    expect(q("h1")?.textContent).toBe("Файлы Gora повредились при загрузке")
    expect(q("[data-auto-retry]")).toBeNull()
    expect(button("Пропустить обновление")).toBeUndefined()
    await click(q("[data-retry]"))
    expect(api.retry).toHaveBeenCalled()
  })

  it("busy updates offer waiting, a failed update offers skipping it, a lost connection offers to reconnect (and no rollback)", async () => {
    await toInstallScreen()
    const failed = (id: string, code: string, phase: "failed" | "paused" = "failed") => snap({ phase, steps: [{ id: id as never, status: phase === "failed" ? "failed" : "running", code: code as never }], error: { code: code as never, message: "m" } })
    await act(async () => push(failed("apt", "busy-updates")))
    expect(q("[data-retry]")?.textContent).toContain("Подождать ещё")
    await act(async () => push(failed("apt", "apt-failed")))
    expect(q("h1")?.textContent).toBe("Система сервера не смогла обновиться")
    await click(button("Пропустить обновление"))
    expect(api.skip).toHaveBeenCalledWith("apt")
    await act(async () => push(failed("docker", "connection-lost", "paused")))
    expect(q("h1")?.textContent).toBe("Связь с сервером прервалась")
    expect(text()).toContain("Установка на сервере продолжается.")
    expect(q("[data-retry]")?.textContent).toContain("Подключиться снова")
    await click(button("Не помогает?"))
    expect(q("[data-rollback]")).toBeNull()
  })

  it("«Отменить установку» asks first and says system updates stay", async () => {
    await toInstallScreen()
    await act(async () => push(snap({ phase: "failed", steps: [{ id: "compose", status: "failed" }], error: { code: "not-started", message: "m" } })))
    await click(button("Не помогает?"))
    await click(q("[data-rollback]"))
    expect(q("h1")?.textContent).toBe("Отменить установку?")
    expect(text()).toContain("Обновления системы не откатываются")
    expect(api.rollback).not.toHaveBeenCalled()
    await click(q("[data-rollback-confirm]"))
    expect(api.rollback).toHaveBeenCalled()
  })

  it("the stop link asks, and stopping tells the engine; «Продолжить установку» keeps going", async () => {
    await toInstallScreen()
    await act(async () => push(steps(["running"], ["apt"])))
    await click(q("[data-stop-ask]"))
    expect(q("h1")?.textContent).toBe("Остановить установку?")
    expect(text()).toContain("Сервер не сломается. Всё уже установленное останется на нём.")
    await click(q("[data-keep-going]"))
    expect(q("h1")?.textContent).toBe("Gora устанавливается")
    await click(q("[data-stop-ask]"))
    await click(q("[data-stop-now]"))
    expect(api.cancel).toHaveBeenCalled()
  })

  it("the finished installation: «Готово», what to do later, the connection and the restart", async () => {
    await toInstallScreen()
    await act(async () => push(steps(["done", "done", "done", "done"], undefined, { phase: "done", rebootRequired: true })))
    expect(q("h1")?.textContent).toBe("Готово. Gora работает на сервере")
    expect(text()).toContain("Gora откроется заново через несколько секунд")
    expect(text()).toContain("Можно сделать позже — Gora напомнит")
    expect(text()).toContain("Сменить пароль сервера")
    expect(text()).toContain("Подключить телефон")
    expect(text()).toContain("Сервер просит перезагрузку")
    await click(button("Перезагрузить сейчас"))
    expect(api.reboot).toHaveBeenCalled()
    await click(button("Что изменилось на сервере"))
    expect(text()).toContain("/srv/gora")
    await click(q("[data-finish]"))
    await flush()
    expect(api.connectOwner).toHaveBeenCalledWith({ host: "203.0.113.10" })
    expect(api.restart).toHaveBeenCalled()
  })

  it("no «change the password» advice when Gora was not given root's password", async () => {
    await toInstallScreen()
    await act(async () => push(steps(["done"], ["finish"], { phase: "done" })))
    expect(text()).toContain("Подключить телефон")
  })

  it("a finished installation whose computer was not connected yet opens straight on «Готово» after a restart", async () => {
    api.resumeInfo.mockResolvedValueOnce({ host: "10.0.0.5", port: 22, user: "root", mode: "rent", done: 9, total: 9, finished: true })
    api.resume.mockResolvedValueOnce(snap({ phase: "done" }))
    await show(installer())
    await flush()
    expect(api.resume).toHaveBeenCalled()
    expect(text()).toContain("Готово. Gora работает на сервере")
    expect(text()).not.toContain("не закончена")
  })

  it("an unfinished installation is offered on start; «Начать заново» discards it", async () => {
    api.resumeInfo.mockResolvedValueOnce({ host: "10.0.0.5", port: 22, user: "root", mode: "rent", done: 3, total: 9 })
    await show(installer())
    await flush()
    expect(text()).toContain("Установка на 10.0.0.5 не закончена")
    expect(text()).toContain("3 из 9")
    await click(button("Начать заново"))
    await flush()
    expect(api.discardResume).toHaveBeenCalled()
    expect(text()).toContain("Арендуйте сервер")
  })
})

describe("own computer", () => {
  const found = [
    { host: "192.168.1.50", addresses: ["192.168.1.50"], port: 22, name: "Mac mini", service: "ssh" },
    { host: "192.168.1.60", addresses: ["192.168.1.60"], port: 22, name: "Office", service: "gora" },
  ]

  it("lists computers found on the network as choices, marks Gora ones, and Continue fills the address", async () => {
    api.discover.mockResolvedValueOnce(found)
    await show(installer({ mode: "own" }))
    await flush()
    expect(text()).toContain("Выберите компьютер")
    expect(text()).toContain("Это компьютеры в том же Wi‑Fi или у того же роутера, что и этот.")
    const list = q('[data-testid="discovered"]')!
    expect(list.textContent).toContain("Mac mini")
    expect(list.textContent).toContain("Office")
    expect(list.textContent).toContain("Gora уже установлена")
    expect(list.querySelectorAll('[role="radio"]').length).toBe(2)
    await click(list.querySelectorAll('[role="radio"]')[1])
    await click(button("Продолжить"))
    expect(hostInput().value).toBe("192.168.1.60")
    expect(text()).toContain("Введите пароль от выбранного компьютера.")
  })

  it("nothing found: three things to check, search again, or enter the address by hand", async () => {
    await show(installer({ mode: "own" }))
    await flush()
    expect(text()).toContain("Компьютер не нашёлся")
    expect(text()).toContain("Компьютер включён")
    expect(text()).toContain("Он в том же Wi‑Fi")
    expect(text()).toContain("На нём Linux")
    api.discover.mockResolvedValueOnce(found)
    await click(q("[data-search-again]"))
    await flush()
    expect(api.discover).toHaveBeenCalledTimes(2)
    expect(text()).toContain("Выберите компьютер")
  })

  it("a computer that is off or asleep is told apart from a closed SSH port, and can be woken", async () => {
    api.reach.mockResolvedValueOnce("timeout").mockResolvedValueOnce("refused")
    await show(installer({ mode: "own" }))
    await flush()
    await click(q("[data-manual]"))
    const host = hostInput()
    await typeInto(host, "192.168.1.70")
    await act(async () => { host.dispatchEvent(new FocusEvent("focusout", { bubbles: true })) })
    await flush()
    expect(text()).toContain("Компьютер не отвечает: он выключен, спит или в другой сети.")
    await typeInto(dom.host.querySelector('input[placeholder="aa:bb:cc:dd:ee:ff"]') as HTMLInputElement, "aa:bb:cc:dd:ee:ff")
    await click(button("Разбудить"))
    await flush()
    expect(api.wake).toHaveBeenCalledWith({ mac: "aa:bb:cc:dd:ee:ff" })
    expect(text()).toContain("Сигнал отправлен")
    await click(button("Проверить"))
    await flush()
    expect(text()).toContain("вход по SSH закрыт (порт 22)")
  })

  it("an own computer offers keep-awake among the protection settings and installs with its defaults", async () => {
    const linux = { ...facts }
    api.authorize.mockResolvedValueOnce(snap({ evaluation: evaluateHost(linux, { own: true }), target: { host: "h", port: 22, user: "me", mode: "own" } }))
    await toConnect("own")
    expect(q('[data-testid="check-list"]')?.textContent).toContain("компьютер может засыпать")
    await click(button("Настройки защиты"))
    expect(text()).toContain("Не давать компьютеру засыпать")
    await click(q("[data-install]"))
    await flush()
    expect(api.start).toHaveBeenCalledWith(expect.objectContaining({ keepAwake: true, firewall: false }))
  })

  it("a login other than root and the key file live behind the «Логин не root» line; a picked key switches to the key's password", async () => {
    await show(installer({ mode: "own" }))
    await flush()
    await click(q("[data-manual]"))
    expect(dom.host.querySelector('input[placeholder="root"]')).toBeNull()
    await click(button("Логин не root"))
    await typeInto(dom.host.querySelector('input[placeholder="root"]') as HTMLInputElement, "me")
    expect(text()).toContain("sudo без пароля")
    await click(q("[data-pick-key]"))
    await flush()
    expect(text()).toContain("Пароль от ключа, если он есть")
    expect(text()).toContain("/home/me/.ssh/id_ed25519")
    await typeInto(hostInput(), "192.168.1.70")
    await click(connectButton())
    await flush()
    expect(api.authorize).toHaveBeenCalledWith({ mode: "key", keyFile: "/home/me/.ssh/id_ed25519", passphrase: undefined })
  })
})

describe("inside the wizard shell", () => {
  const shell = (props: Partial<React.ComponentProps<typeof ServerInstaller>> = {}) => (
    <WizardShell stepKey="server:rent">{installer({ embedded: true, ...props })}</WizardShell>
  )
  const stepLine = () => q("[data-step-bar] [role=img]")?.getAttribute("aria-label")
  const back = () => q("[data-wizard-back]") as HTMLButtonElement

  it("the rent screen publishes its step, its sample order page and the helper's remark; its back leaves the server path", async () => {
    const onCancel = vi.fn()
    await show(shell({ audience: "team", onCancel }))
    await flush()
    expect(stepLine()).toBe("Шаг 3 из 5 · Сервер")
    expect(q("[data-wizard-art]")?.textContent).toContain("Так выглядит заказ")
    expect(q("[data-wizard-art]")?.textContent).toContain("16 ГБ")
    expect(q("[data-wizard-say]")?.textContent).toContain("Заказ занимает минут десять")
    expect(back().getAttribute("aria-hidden")).toBe("false")
    await click(back())
    expect(onCancel).toHaveBeenCalled()
  })

  it("the sample email highlights the line of the field being typed in", async () => {
    await show(shell())
    await flush()
    await click(q("[data-have-server]"))
    expect(q("[data-wizard-art]")?.textContent).toContain("Так выглядит письмо")
    expect(q("[data-wizard-say]")?.textContent).toContain("Нет письма?")
    expect(q("[data-hl='true']")).toBeNull()
    await act(async () => { passwordInput().focus() })
    expect(q("[data-k='pass']")?.getAttribute("data-hl")).toBe("true")
    expect(q("[data-k='host']")?.getAttribute("data-hl")).toBeNull()
    await act(async () => { hostInput().focus() })
    expect(q("[data-k='host']")?.getAttribute("data-hl")).toBe("true")
    // one screen back from the form is the order page
    await click(back())
    expect(q("[data-have-server]")).not.toBeNull()
  })

  it("while installing the right column is the live log and the back becomes the quiet «Остановить установку»", async () => {
    const onCancel = vi.fn()
    await show(shell({ onCancel }))
    await flush()
    await click(q("[data-have-server]"))
    await typeInto(hostInput(), "203.0.113.10")
    await typeInto(passwordInput(), "pw")
    await click(connectButton())
    await flush()
    expect(stepLine()).toBe("Шаг 3 из 5 · Сервер")
    expect(q("[data-wizard-aside]")?.getAttribute("data-wizard-aside")).toBe("art")
    await click(q("[data-install]"))
    await flush()
    await act(async () => push(steps(["done", "running"], ["apt", "docker"])))
    expect(stepLine()).toBe("Шаг 4 из 5 · Установка")
    expect(q("[data-wizard-aside]")?.getAttribute("data-wizard-aside")).toBe("log")
    expect(q("[data-wizard-aside] [data-install-log]")?.textContent).toContain("Подготовка сервера")
    expect(q("[data-wizard-aside] [data-install-log]")?.getAttribute("data-live")).toBe("run")
    expect(back().textContent).toBe("Остановить установку")
    expect(back().getAttribute("aria-hidden")).toBe("false")
    // no second copy of the log under the form: the right column has it
    expect(q('[data-testid="install-log-inline"]')).toBeNull()
    await click(back())
    expect(q("h1")?.textContent).toBe("Остановить установку?")
    expect(back().getAttribute("aria-hidden")).toBe("true")
    expect(onCancel).not.toHaveBeenCalled()
  })

  it("a failure keeps the log on the right, red, with the title «на паузе»; no back arrow", async () => {
    await show(shell())
    await flush()
    await click(q("[data-have-server]"))
    await typeInto(hostInput(), "203.0.113.10")
    await typeInto(passwordInput(), "pw")
    await click(connectButton())
    await flush()
    await click(q("[data-install]"))
    await flush()
    await act(async () => push(steps(["done", "done", "failed"], undefined, { phase: "failed", error: { code: "image-download", message: "x" } })))
    expect(q("[data-wizard-aside] [data-install-log]")?.getAttribute("data-live")).toBe("stop")
    expect(q("[data-wizard-aside] [data-log-title]")?.textContent).toBe("Установка на паузе")
    expect(back().getAttribute("aria-hidden")).toBe("true")
  })

  it("«Готово»: step five, the picture of the connected server, no way back", async () => {
    await show(shell())
    await flush()
    await click(q("[data-have-server]"))
    await typeInto(hostInput(), "203.0.113.10")
    await typeInto(passwordInput(), "pw")
    await click(connectButton())
    await flush()
    await click(q("[data-install]"))
    await flush()
    await act(async () => push(steps(["done"], ["finish"], { phase: "done" })))
    expect(stepLine()).toBe("Шаг 5 из 5 · Готово")
    expect(q("[data-wizard-aside]")?.getAttribute("data-wizard-aside")).toBe("art")
    expect(q("[data-wizard-say]")?.textContent).toContain("Остался один шаг — выбрать ИИ")
    expect(q("[data-wizard-art]")?.textContent).toContain("Ваш сервер")
    expect(back().getAttribute("aria-hidden")).toBe("true")
  })
})

describe("flow chooser (Settings → Сервер → «Подключить сервер»)", () => {
  it("asks rent or own, then shows the matching first screen", async () => {
    await dom.render(<ServerInstallerFlow api={api} pace={0} />)
    expect(text()).toContain("Арендованный сервер")
    expect(text()).toContain("Свой компьютер в сети")
    await click(button("Свой компьютер в сети"))
    await flush()
    expect(text()).toContain("Компьютер не нашёлся")
  })

  it("in the dialog the installer keeps no arrow of its own: it hands its «one screen back» to the dialog", async () => {
    const registered: Array<(() => void) | null> = []
    await dom.render(<ServerInstallerFlow api={api} pace={0} registerBack={(handler) => registered.push(handler)} />)
    await click(button("Арендованный сервер"))
    await flush()
    expect(dom.host.querySelectorAll('button[aria-label="Назад"]').length).toBe(0)
    await click(q("[data-have-server]"))
    expect(typeof registered.at(-1)).toBe("function")
    await act(async () => { registered.at(-1)?.() })
    expect(text()).toContain("Арендуйте сервер")
  })
})

describe("model helpers", () => {
  const translate = createTranslator(catalogs)
  const t: Translate = (key, params) => translate("ru", key, params)

  it("rows: the four things a person understands, then whatever else was found", () => {
    const rows = checkRows(t, evaluateHost(facts, { own: false }))
    expect(rows.map((r) => r.id)).toEqual(["os", "memory", "disk", "internet", "otherServices", "reboot"])
    expect(rows[0]).toMatchObject({ label: "Система сервера", verdict: "подходит", fact: "Ubuntu 24.04", level: "ok" })
    expect(rows[1]).toMatchObject({ verdict: "хватит", level: "ok" })
    const weak = parseProbe(PROBE.replace("mem_mb=7900", "mem_mb=1000"), { isRoot: true, sudoOk: false })
    const bad = checkRows(t, evaluateHost(weak, { own: false })).find((r) => r.id === "memory")!
    expect(bad.level).toBe("bad")
    expect(bad.verdict).toContain("нужно хотя бы 2 ГБ")
    expect(firstStop(t, evaluateHost(weak, { own: false }))?.id).toBe("memoryLow")
    expect(firstStop(t, evaluateHost(facts, { own: false }))).toBeNull()
  })

  it("the log: five stages, steps sorted into them, a download shows its megabytes, a failure shows the failure's title", () => {
    expect(stageOf("apt")).toBe("prepare")
    expect(stageOf("image")).toBe("download")
    expect(stageOf("compose")).toBe("start")
    expect(stageOf("tunnel")).toBe("protect")
    expect(stageOf("finish")).toBe("connect")
    expect(downloadedMb(["a", "Downloading the image x: 412 MB"])).toBe(412)
    expect(downloadedMb(["nothing"])).toBeNull()
    const model = buildLogModel(t, { steps: [{ id: "apt", status: "done" }, { id: "image", status: "failed" }, { id: "compose", status: "pending" }] as never, logTail: ["Downloading the image x: 880 MB"], phase: "failed", failure: "image-download" })
    expect(model.stages.map((s) => s.state)).toEqual(["done", "fail", "pending", "pending", "pending"])
    expect(model.stages[1]!.lines[0]).toMatchObject({ status: "fail", text: "Загрузка прервалась на 61% (880 МБ из 1,4 ГБ)" })
    expect(model.live).toBe("stop")
    expect(model.title).toBe("Установка на паузе")
    const done = buildLogModel(t, { steps: [{ id: "apt", status: "done" }] as never, logTail: [], phase: "done" })
    expect(done.live).toBe("fin")
    expect(done.title).toBe("Установка завершена")
    // raw lines belong to the step that was running; the engine's own lines never show; the megabyte counter replaces itself
    let tech = appendTech({}, [{ id: "apt", status: "done" }, { id: "image", status: "running" }] as never, ["[image] running", "Downloading the image x: 120 MB"], "06:41:07")
    tech = appendTech(tech, [{ id: "apt", status: "done" }, { id: "image", status: "running" }] as never, ["Downloading the image x: 440 MB"], "06:41:08")
    expect(tech).toEqual({ image: [{ time: "06:41:07", text: "Downloading the image x: 440 MB" }] })
    expect(appendTech(tech, [{ id: "image", status: "running" }] as never, ["Downloading the image x: 440 MB"], "06:41:09")).toBe(tech)
    expect(appendTech({}, [{ id: "apt", status: "done" }] as never, ["something"], "06:41:10")).toEqual({})
    // gigabytes: whole and in the language's own format; a shortfall is never rounded away
    expect(formatGb(t, "7.7")).toBe("8")
    expect(formatGb(t, 71)).toBe("71")
    expect(formatGb(t, 7.7, { needed: 8 })).toBe("7,7")
    expect(formatGb(t, 3.1, { needed: 8 })).toBe("3")
    expect(currentAction(t, [{ id: "apt", status: "done" }, { id: "docker", status: "running" }] as never, [])).toEqual({ text: "Ставится программа для запуска Gora", stage: "prepare" })
  })

  it("every step, failure code, error cause and host check has text in both languages", async () => {
    const stepIds: InstallStepId[] = ["apt", "base", "docker", "user", "image", "pair", "tunnel", "compose", "firewall", "keepawake", "tailscale", "harden", "finish"]
    for (const locale of ["ru", "en"] as const) {
      const tr = createTranslator(catalogs)
      for (const id of stepIds) for (const group of ["run", "ok"]) expect(tr(locale, `serverInstaller.log.${group}.${id}`), `${locale} ${group} ${id}`).not.toBe(`serverInstaller.log.${group}.${id}`)
      for (const code of ["connection-lost", "busy-updates", "apt-failed", "image-download", "image-verify", "no-space", "not-started", "no-code", "step-failed", "cancelled"]) {
        for (const part of ["title", "what", "todo"]) expect(tr(locale, `serverInstaller.install.fail.${code}.${part}`)).not.toBe(`serverInstaller.install.fail.${code}.${part}`)
      }
      for (const cause of ["timeout", "refused", "dns", "auth", "passphrase", "password-disabled", "no-admin", "throttled", "no-key-file", "key-not-accepted", "hostkey-changed", "hostkey-unknown", "closed", "invalid-input", "image-unset", "already-installed", "unsupported-host", "generic"]) {
        expect(tr(locale, `serverInstaller.errors.${cause}`)).not.toBe(`serverInstaller.errors.${cause}`)
      }
      for (const id of ["hostMac", "hostWindows", "osUnsupported", "arch", "virt", "cgroup", "systemd", "memoryLow", "diskLow", "internet", "port4820", "admin", "installed"]) {
        expect(tr(locale, `serverInstaller.check.stop.${id}`, { name: "n", arch: "a", gb: 1, virt: "v", need: 1 })).not.toBe(`serverInstaller.check.stop.${id}`)
      }
    }
  })

  it("the failures that clear up by themselves are retried automatically", () => {
    expect(AUTO_RETRY_CODES).toEqual(["connection-lost", "image-download"])
    expect(describeFailure(t, "no-space").title).toBe("На сервере кончилось место")
  })

  it("error wording follows the mockup and falls back safely", () => {
    const tt: Translate = (key: string, params?: Params) => (params ? `${key}:${JSON.stringify(params)}` : key)
    expect(describeInstallerError(tt, { data: { cause: "refused" } }, { host: "h", port: 2222, user: "u" })).toContain("errors.refused")
    expect(describeInstallerError(tt, new Error("boom"), { host: "h", port: 22, user: "u" })).toContain("errors.generic")
  })

  it("failure buttons: skip only for optional steps, no rollback while only the connection dropped", () => {
    expect(failureActions({ id: "apt", status: "failed" }, "apt-failed").skip).toBe("apt")
    expect(failureActions({ id: "image", status: "failed" }, "image-verify").skip).toBeNull()
    expect(failureActions({ id: "docker", status: "running" }, "connection-lost").rollback).toBe(false)
    expect(failureActions({ id: "compose", status: "failed" }, "not-started").rollback).toBe(true)
    expect(failureActions({ id: "finish", status: "failed" }, "no-code", true).rollback).toBe(false)
  })

  it("the connect address is the tailnet one only when this computer is on the tailnet too", () => {
    const hosts = [{ kind: "lan" as const, host: "192.168.1.5" }, { kind: "tailscale" as const, host: "gora.tail.ts.net" }]
    expect(pickConnectHost(hosts, "running")).toBe("gora.tail.ts.net")
    expect(pickConnectHost(hosts, "absent")).toBe("192.168.1.5")
    expect(defaultOptions("own", { sleepPossible: true }).keepAwake).toBe(true)
    expect(defaultOptions("rent", { sleepPossible: true }).keepAwake).toBe(false)
    expect(validAccess({ host: "h", port: "22", user: "root", mode: "password", password: "", keyFile: "" })).toBe(false)
    expect(validAccess({ host: "h", port: "99999", user: "root", mode: "key", password: "", keyFile: "k" })).toBe(false)
  })
})
