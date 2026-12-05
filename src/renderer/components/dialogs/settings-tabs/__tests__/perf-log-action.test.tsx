// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { createStore, Provider } from "jotai"
import { afterEach, expect, it, vi } from "vitest"
import { searchSettings } from "../../../../features/settings/settings-model"

vi.mock("../updates-admin-section", () => ({ UpdatesAdminSection: () => null }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
  delete window.goraPerf
})

async function renderAbout() {
  const { AgentsBetaTab } = await import("../agents-beta-tab")
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(<Provider store={createStore()}><AgentsBetaTab embedded /></Provider>))
}

it("Настройки → О программе: «Диагностика» shows the performance log in Finder", async () => {
  const revealLog = vi.fn()
  window.goraPerf = { send: vi.fn(), revealLog }
  await renderAbout()
  expect(document.body.textContent).toContain("Диагностика")
  expect(document.body.textContent).toContain("Журнал производительности")
  const button = Array.from(document.querySelectorAll("button")).find((candidate) => candidate.textContent === "Показать в Finder")!
  await act(async () => button.click())
  expect(revealLog).toHaveBeenCalledTimes(1)
})

it("is absent where there is no desktop log (the phone PWA)", async () => {
  await renderAbout()
  expect(document.body.textContent).not.toContain("Диагностика")
})

it("settings search finds it", () => {
  expect(searchSettings("диагностика").map((result) => result.id)).toContain("about:version")
  expect(searchSettings("журнал производительности").map((result) => result.id)).toContain("about:version")
})
