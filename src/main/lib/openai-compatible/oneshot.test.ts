import { beforeEach, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({
  provider: { id: "openai:lfm", name: "Мой сервер", baseUrl: "http://127.0.0.1:9", apiKey: "fake-secret-key", models: ["saved"], defaultModel: "lfm2-8b", enabled: true } as Record<string, unknown> | null,
}))
vi.mock("./config", () => ({
  getOpenAICompatibleProvider: async () => {
    if (!state.provider) throw new Error("OpenAI-compatible provider is disabled")
    return state.provider
  },
}))

const { compatibleOneShot, stripThinking } = await import("./oneshot")

const base = { providerId: "openai:lfm", model: null, system: "QA система", prompt: "QA вопрос", timeoutMs: 5000 }

beforeEach(() => {
  state.provider = { id: "openai:lfm", name: "Мой сервер", baseUrl: "http://127.0.0.1:9", apiKey: "fake-secret-key", models: ["saved"], defaultModel: "lfm2-8b", enabled: true }
})

it("one non-streaming completion: system + prompt, the default model, no tools, no retries, an abort signal", async () => {
  const generate = vi.fn(async (_options: Record<string, unknown>) => ({ text: "<think>долго думаю</think>\n  Ответ  " }))
  expect(await compatibleOneShot(base, { generate: generate as never })).toBe("Ответ")
  const options = generate.mock.calls[0]![0] as Record<string, any>
  expect(options).toMatchObject({ system: "QA система", prompt: "QA вопрос", maxRetries: 0 })
  expect(options.tools).toBeUndefined()
  expect(options.abortSignal).toBeInstanceOf(AbortSignal)
  expect(options.model.modelId).toBe("lfm2-8b")
  await compatibleOneShot({ ...base, model: "exact/model:q4" }, { generate: generate as never })
  expect((generate.mock.calls[1]![0] as Record<string, any>).model.modelId).toBe("exact/model:q4")
})

it("Russian reasons: disabled connection, no model, empty answer, timeout; the key never leaks", async () => {
  state.provider = null
  await expect(compatibleOneShot(base, { generate: vi.fn() as never })).rejects.toThrow("подключение выключено или удалено")
  state.provider = { id: "openai:lfm", name: "x", baseUrl: "http://127.0.0.1:9", apiKey: "", models: [], defaultModel: null, enabled: true }
  await expect(compatibleOneShot(base, { generate: vi.fn() as never })).rejects.toThrow("у подключения не выбрана модель")
  state.provider = { id: "openai:lfm", name: "x", baseUrl: "http://127.0.0.1:9", apiKey: "fake-secret-key", models: ["m"], defaultModel: null, enabled: true }
  await expect(compatibleOneShot(base, { generate: (async () => ({ text: "<think>только мысли</think>" })) as never })).rejects.toThrow("пустой ответ")
  const leak = compatibleOneShot(base, { generate: (async () => { throw new Error("bad key fake-secret-key") }) as never })
  await expect(leak).rejects.toThrow("bad key [ключ скрыт]")
  const slow = compatibleOneShot({ ...base, timeoutMs: 20 }, {
    generate: ((options: { abortSignal: AbortSignal }) => new Promise((_, reject) => options.abortSignal.addEventListener("abort", () => reject(new Error("AbortError"))))) as never,
  })
  await expect(slow).rejects.toThrow("модель не ответила вовремя")
})

it("strips reasoning blocks, including one without its opening tag", () => {
  expect(stripThinking("<think>a</think>b<think>c</think>d")).toBe("bd")
  expect(stripThinking("размышления</think>\nОтвет")).toBe("Ответ")
  expect(stripThinking("Просто ответ")).toBe("Просто ответ")
})
