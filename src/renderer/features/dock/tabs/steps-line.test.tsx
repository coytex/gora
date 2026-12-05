// @vitest-environment jsdom
import { Provider, createStore } from "jotai"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, expect, it } from "vitest"
import { currentTaskToolsAtomFamily, currentTodosAtomFamily } from "../../agents/atoms"
import { StepsLine } from "./steps-line"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

async function render(store: ReturnType<typeof createStore>, subChatId = "sc1") {
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () =>
    root!.render(
      <Provider store={store}>
        <StepsLine subChatId={subChatId} />
      </Provider>,
    ),
  )
}
const line = () => document.querySelector<HTMLElement>('[data-testid="steps-line"]')

it("renders nothing while the sub-chat has no steps", async () => {
  await render(createStore())
  expect(line()).toBeNull()
})

it("shows «Шаги 2/4 · текущий шаг» from the todo list", async () => {
  const store = createStore()
  store.set(currentTodosAtomFamily("sc1"), {
    creationToolCallId: null,
    todos: [
      { content: "Модель", status: "completed" },
      { content: "Каркас", status: "completed" },
      { content: "Вкладки", status: "in_progress", activeForm: "Пишу вкладки" },
      { content: "Подключение", status: "pending" },
    ],
  })
  await render(store)
  expect(line()?.textContent).toBe("Шаги 2/4· Пишу вкладки")
})

it("prefers task tools over the todo list and drops the task number", async () => {
  const store = createStore()
  store.set(currentTodosAtomFamily("sc1"), { creationToolCallId: null, todos: [{ content: "старое", status: "pending" }] })
  store.set(currentTaskToolsAtomFamily("sc1"), {
    tasks: [
      { id: "1", subject: "Первый", status: "completed" },
      { id: "2", subject: "Второй", status: "pending" },
    ],
  })
  await render(store)
  expect(line()?.textContent).toBe("Шаги 1/2· Второй")
})

it("says the steps are done", async () => {
  const store = createStore()
  store.set(currentTodosAtomFamily("sc1"), { creationToolCallId: null, todos: [{ content: "a", status: "completed" }] })
  await render(store)
  expect(line()?.textContent).toBe("Шаги 1/1· все выполнены")
})

it("keeps each sub-chat's steps apart", async () => {
  const store = createStore()
  store.set(currentTodosAtomFamily("other"), { creationToolCallId: null, todos: [{ content: "чужой", status: "pending" }] })
  await render(store, "sc1")
  expect(line()).toBeNull()
})
