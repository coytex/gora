import { describe, expect, it } from "vitest"
import { classifyProviderError } from "./provider-error"

const OUTRUN =
  "This request needs more available credit. Estimated minimum available credit: $0.04; currently available: $0.02. Add credit. [Outrun code: CREDIT_REQUEST_TOO_LARGE; request id 1]"

describe("classifyProviderError", () => {
  it("reads an out-of-credit message with provider and amounts", () => {
    expect(classifyProviderError(OUTRUN)).toEqual({ kind: "credit", provider: "Outrun", needed: "$0.04", available: "$0.02" })
  })
  it("treats HTTP 402 as credit even without amounts", () => {
    expect(classifyProviderError("HTTP 402: payment required").kind).toBe("credit")
  })
  it("knows key, rate-limit, server and model errors, in the runtime's own wording too", () => {
    expect(classifyProviderError("Сервер отклонил доступ. Проверьте ключ в Настройки → Провайдеры.").kind).toBe("auth")
    expect(classifyProviderError("401 Unauthorized").kind).toBe("auth")
    expect(classifyProviderError("Сервер ограничил запросы. Подождите и повторите отправку.").kind).toBe("rate")
    expect(classifyProviderError("Rate limit exceeded (HTTP 429)")).toMatchObject({ kind: "rate", status: 429 })
    expect(classifyProviderError("Сервер провайдера недоступен (HTTP 503). Повторите позже.")).toMatchObject({ kind: "server", status: 503 })
    expect(classifyProviderError("The model `x` does not exist").kind).toBe("model")
  })
  it("leaves anything else as other", () => {
    expect(classifyProviderError("boom").kind).toBe("other")
    expect(classifyProviderError(null).kind).toBe("other")
  })
})
