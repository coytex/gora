// @vitest-environment jsdom
import { Provider, createStore } from "jotai"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, expect, it } from "vitest"
import { runNoticesAtom } from "../../atoms/run-notices"
import { RunStatusNotice } from "../run-status-notice"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

const REASON = "tool acp.acp_provider_agent_dynamic_tool (toolCallId=2:tool_VDzm) had no result before the runtime restarted"

async function render(status: "uncertain" | "interrupted", reason: string | null) {
  const store = createStore()
  store.set(runNoticesAtom, new Map([["sc", { runId: "r1", status, reason, at: 0 }]]))
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(<Provider store={store}><RunStatusNotice subChatId="sc" /></Provider>))
}

it("says in one human sentence that the result is unknown, without the raw reason", async () => {
  await render("uncertain", REASON)
  const text = document.body.textContent ?? ""
  expect(text).toContain("Неизвестно, получилось ли действие")
  expect(text).toContain("Проверьте результат")
  expect(text).not.toContain("toolCallId")
  expect(document.querySelector("[data-run-notice-details]")).toBeNull()
})

it("«Подробнее» opens the technical reason", async () => {
  await render("uncertain", REASON)
  await act(async () => (document.querySelector("[data-run-notice-details-toggle]") as HTMLElement).click())
  expect(document.querySelector("[data-run-notice-details]")?.textContent).toContain("toolCallId=2:tool_VDzm")
})

it("has no «Подробнее» without a reason", async () => {
  await render("interrupted", null)
  expect(document.querySelector("[data-run-notice-details-toggle]")).toBeNull()
})

const OUTRUN =
  "This request needs more available credit. Estimated minimum available credit: $0.04; currently available: $0.02. [Outrun code: CREDIT_REQUEST_TOO_LARGE; id 1]"

async function renderFailed(reason: string) {
  const store = createStore()
  store.set(runNoticesAtom, new Map([["sc", { runId: "r1", status: "failed" as const, reason, at: 0 }]]))
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(<Provider store={store}><RunStatusNotice subChatId="sc" /></Provider>))
}

it("an out-of-credit failure is one clear sentence with the amounts, the raw text under «Подробнее», and two actions", async () => {
  await renderFailed(OUTRUN)
  const text = document.body.textContent ?? ""
  expect(text).toContain("Запрос не выполнен")
  expect(text).toContain("У провайдера Outrun закончился баланс: нужно $0.04, доступно $0.02. Пополните баланс или выберите другую модель.")
  expect(text).not.toContain("CREDIT_REQUEST_TOO_LARGE")
  expect(document.querySelector('[role="alert"]')).not.toBeNull()
  expect(document.querySelector('[data-run-notice-action="provider"]')).not.toBeNull()
  await act(async () => (document.querySelector("[data-run-notice-details-toggle]") as HTMLElement).click())
  expect(document.querySelector("[data-run-notice-details]")?.textContent).toContain("CREDIT_REQUEST_TOO_LARGE")
})

it("«Сменить модель» asks the composer of this chat to open its model menu", async () => {
  await renderFailed(OUTRUN)
  const seen: unknown[] = []
  window.addEventListener("gora:open-model-menu", (event) => seen.push((event as CustomEvent).detail), { once: true })
  await act(async () => (document.querySelector('[data-run-notice-action="model"]') as HTMLElement).click())
  expect(seen).toEqual([{ subChatId: "sc" }])
})

it.each([
  ["HTTP 429 too many requests", "ограничил число запросов"],
  ["Сервер провайдера недоступен (HTTP 503). Повторите позже.", "Сервер провайдера не отвечает"],
  ["Сервер отклонил доступ. Проверьте ключ в Настройки → Провайдеры.", "не принял ключ"],
  ["boom", "Провайдер вернул ошибку"],
])("a generic failure %s reads as a short sentence, raw message kept", async (raw, sentence) => {
  await renderFailed(raw)
  expect(document.body.textContent).toContain(sentence)
  await act(async () => (document.querySelector("[data-run-notice-details-toggle]") as HTMLElement).click())
  expect(document.querySelector("[data-run-notice-details]")?.textContent).toBe(raw)
})
