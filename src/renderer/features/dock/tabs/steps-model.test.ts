import { describe, expect, it } from "vitest"
import {
  mergeSteps,
  stepLabel,
  stepShortLabel,
  stepsLineText,
  summarizeSteps,
  type StepItem,
} from "./steps-model"

const todo = (content: string, status: StepItem["status"], activeForm?: string): StepItem => ({ content, status, activeForm })

describe("mergeSteps", () => {
  it("uses the legacy todo list when there are no task tools", () => {
    const legacy = [todo("Написать тесты", "pending")]
    expect(mergeSteps(legacy, [])).toBe(legacy)
  })

  it("prefers task tools and numbers them", () => {
    const merged = mergeSteps([todo("старое", "pending")], [
      { id: "1", subject: "Модель", status: "completed" },
      { id: "2", subject: "Каркас", status: "in_progress", activeForm: "Пишу каркас" },
    ])
    expect(merged).toEqual([
      { content: "1. Модель", status: "completed", activeForm: undefined },
      { content: "2. Каркас", status: "in_progress", activeForm: "Пишу каркас" },
    ])
  })
})

describe("summarizeSteps", () => {
  it("counts completed steps out of all and finds the one in progress", () => {
    const summary = summarizeSteps([todo("a", "completed"), todo("b", "completed"), todo("c", "in_progress", "Делаю c"), todo("d", "pending")])
    expect(summary).toMatchObject({ total: 4, completed: 2, allDone: false })
    expect(summary.current?.content).toBe("c")
  })

  it("falls back to the first pending step when none is in progress", () => {
    expect(summarizeSteps([todo("a", "completed"), todo("b", "pending")]).current?.content).toBe("b")
  })

  it("is all done when every step is completed, with no current step", () => {
    const summary = summarizeSteps([todo("a", "completed"), todo("b", "completed")])
    expect(summary).toMatchObject({ total: 2, completed: 2, allDone: true, current: null })
  })

  it("an empty list is not done", () => {
    expect(summarizeSteps([])).toMatchObject({ total: 0, completed: 0, allDone: false, current: null })
  })
})

describe("labels and the line text", () => {
  it("shows the active form while a step runs and the content otherwise", () => {
    expect(stepLabel(todo("Написать тесты", "in_progress", "Пишу тесты"))).toBe("Пишу тесты")
    expect(stepLabel(todo("Написать тесты", "pending", "Пишу тесты"))).toBe("Написать тесты")
    expect(stepLabel(todo("Написать тесты", "in_progress"))).toBe("Написать тесты")
  })

  it("drops the task number in the short label", () => {
    expect(stepShortLabel(todo("3. Каркас дока", "pending"))).toBe("Каркас дока")
    expect(stepShortLabel(todo("Версия 2.0 готова", "pending"))).toBe("Версия 2.0 готова")
  })

  it("writes «Шаги 2/7 · текущий шаг»", () => {
    const steps = [
      ...Array.from({ length: 2 }, (_, i) => todo(`${i + 1}. готово`, "completed")),
      todo("3. Модель дока", "in_progress", "Пишу dock-model"),
      ...Array.from({ length: 4 }, (_, i) => todo(`${i + 4}. дальше`, "pending")),
    ]
    expect(stepsLineText(summarizeSteps(steps))).toBe("Шаги 2/7 · Пишу dock-model")
  })

  it("says everything is done, and says nothing without steps", () => {
    expect(stepsLineText(summarizeSteps([todo("a", "completed")]))).toBe("Шаги 1/1 · все выполнены")
    expect(stepsLineText(summarizeSteps([]))).toBeNull()
  })
})
