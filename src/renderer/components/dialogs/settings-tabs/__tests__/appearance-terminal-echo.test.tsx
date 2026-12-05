// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { createStore, Provider } from "jotai"
import { afterEach, expect, it, vi } from "vitest"

vi.mock("../../../../features/settings/models/models-settings-pane", () => ({ ModelsSettingsPane: () => null }))
vi.mock("../../../../lib/trpc", () => ({ trpc: (() => { const hooks: Record<string, unknown> = { useQuery: () => ({}), useMutation: () => ({}), useUtils: () => ({}) }; const node: unknown = new Proxy({}, { get: (_t, key) => hooks[key as string] ?? node }); return node })(), trpcClient: {} }))
vi.mock("../../../../lib/runtime-target", async (importOriginal) => ({ ...(await importOriginal<object>()), useRuntimeTarget: () => ({ target: null }), isProfileFenced: () => false }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as unknown as typeof window.matchMedia

let root: Root | null = null
afterEach(async () => { await act(async () => root?.unmount()); root = null; document.body.innerHTML = ""; localStorage.clear() })

it("Настройки → Основные: «Мгновенный ввод в терминале» is Авто by default and switches to Вкл and Выкл", async () => {
  const { terminalPredictiveEchoAtom } = await import("../../../../lib/atoms")
  const { AgentsPreferencesTab } = await import("../agents-preferences-tab")
  const store = createStore()
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(<Provider store={store}><AgentsPreferencesTab section="general" embedded /></Provider>))
  expect(document.body.textContent).toContain("Мгновенный ввод в терминале")
  expect(store.get(terminalPredictiveEchoAtom)).toBe("auto")
  const group = document.querySelector('[aria-label="Мгновенный ввод в терминале"]')!
  const option = (label: string) => Array.from(group.querySelectorAll("button")).find((b) => b.textContent === label)!
  expect(option("Авто").getAttribute("aria-checked")).toBe("true")
  await act(async () => option("Вкл").click())
  expect(store.get(terminalPredictiveEchoAtom)).toBe("on")
  await act(async () => option("Выкл").click())
  expect(store.get(terminalPredictiveEchoAtom)).toBe("off")
  // Per device, like the theme
  expect(localStorage.getItem("preferences:terminal-predictive-echo")).toBe(JSON.stringify("off"))
})
