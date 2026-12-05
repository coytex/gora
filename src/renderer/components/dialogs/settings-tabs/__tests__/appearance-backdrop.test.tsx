// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { createStore, Provider } from "jotai"
import { afterEach, expect, it, vi } from "vitest"

vi.mock("next-themes", () => ({ useTheme: () => ({ resolvedTheme: "light", setTheme: () => {} }) }))
vi.mock("../../../../lib/runtime-target", async (importOriginal) => ({ ...(await importOriginal<object>()), useRuntimeTarget: () => ({ target: null }), isProfileFenced: () => false }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as unknown as typeof window.matchMedia

let root: Root | null = null
afterEach(async () => { await act(async () => root?.unmount()); root = null; document.body.innerHTML = "" })

const render = async (store: ReturnType<typeof createStore>) => {
  const { AgentsAppearanceTab } = await import("../agents-appearance-tab")
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(<Provider store={store}><AgentsAppearanceTab /></Provider>))
}
const backdropLabel = () => document.querySelector('[aria-label="Фон чата"]')?.textContent

it("Настройки → Внешний вид: «Фон чата» is one choice that also carries the visibility of the binary code", async () => {
  localStorage.clear()
  const { chatBackdropAtom, chatBackdropIntensityAtom } = await import("../../../../lib/atoms")
  const store = createStore()
  await render(store)
  expect(document.body.textContent).toContain("Фон чата")
  // Binary code, quiet: the defaults.
  expect(store.get(chatBackdropAtom)).toBe("binary")
  expect(store.get(chatBackdropIntensityAtom)).toBe("quiet")
  expect(backdropLabel()).toBe("Двоичный код · тихо")
  // Every combination reads back from the two stored values.
  await act(async () => store.set(chatBackdropIntensityAtom, "normal"))
  expect(backdropLabel()).toBe("Двоичный код")
  await act(async () => store.set(chatBackdropIntensityAtom, "bright"))
  expect(backdropLabel()).toBe("Двоичный код · ярко")
  for (const [value, label] of [["relief", "Рельеф"], ["dots", "Точки"], ["none", "Без фона"]] as const) {
    await act(async () => store.set(chatBackdropAtom, value))
    expect(backdropLabel()).toBe(label)
  }
})

it("there is no separate «Заметность» control any more", async () => {
  localStorage.clear()
  await render(createStore())
  expect(document.querySelector('[aria-label="Заметность"]')).toBeNull()
  expect(document.body.textContent).not.toContain("Заметность")
})

it("«Мгновенный ввод в терминале», «Иконка проекта» and «Разворачивать список задач» are not appearance settings", async () => {
  localStorage.clear()
  await render(createStore())
  for (const text of ["Мгновенный ввод в терминале", "Иконка проекта", "Разворачивать список задач", "Поиск тем в редакторах"]) expect(document.body.textContent).not.toContain(text)
})
