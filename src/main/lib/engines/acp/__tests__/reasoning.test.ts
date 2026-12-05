import { beforeEach, describe, expect, it, vi } from "vitest"
import { acpReasoningCapability, applyAcpThoughtLevel, findThoughtOption, kimiConfigReasoning, rememberThoughtOption, resetAcpReasoningForTests } from "../reasoning"

const KIMI_TOML = `default_model = "kimi-code/kimi-for-coding"

[models."kimi-code/kimi-for-coding"]
provider = "managed:kimi-code"
capabilities = [ "thinking", "always_thinking", "image_in", "tool_use" ]
support_efforts = [ "low", "high", "max" ]
default_effort = "max"

[models."kimi-code/kimi-for-coding-highspeed"]
capabilities = [ "thinking", "always_thinking" ]

[thinking]
enabled = true
`

const thinking = (current: string, values: string[]) => ({ type: "select", id: "thinking", category: "thought_level", currentValue: current, options: values.map((value) => ({ value, name: value })) })

function fakeProvider(configOptions: unknown, sessionId = "s1", createdWith?: string) {
  const setSessionConfigOption = vi.fn(async () => ({}))
  const sessionResponse = { sessionId, configOptions, ...(createdWith ? { models: { currentModelId: createdWith } } : {}) }
  const provider = { model: { connection: { setSessionConfigOption }, sessionResponse, sessionId }, getSessionId: () => sessionId }
  return { provider: provider as never, setSessionConfigOption }
}

beforeEach(() => resetAcpReasoningForTests())

describe("Kimi reasoning levels", () => {
  it("predicts the ACP thinking option from config.toml (always_thinking drops off)", () => {
    expect(kimiConfigReasoning(KIMI_TOML)).toEqual({ levels: ["low", "high", "max"], defaultLevel: "max", ultra: "fanout" })
    const highspeed = KIMI_TOML.replace('default_model = "kimi-code/kimi-for-coding"', 'default_model = "kimi-code/kimi-for-coding-highspeed"')
    expect(kimiConfigReasoning(highspeed)).toEqual({ levels: ["on"], defaultLevel: "on", ultra: null })
    const toggle = `default_model = "m"\n[models."m"]\ncapabilities = [ "thinking" ]\n[thinking]\nenabled = false\n`
    expect(kimiConfigReasoning(toggle)).toEqual({ levels: ["off", "on"], defaultLevel: "off", ultra: null })
    expect(kimiConfigReasoning(`default_model = "m"\n[models."m"]\ncapabilities = [ "image_in" ]\n`)).toBeNull()
  })

  it("prefers what the agent's session answered over the config", () => {
    expect(acpReasoningCapability("kimi", null, () => KIMI_TOML)?.levels).toEqual(["low", "high", "max"])
    const { provider } = fakeProvider([{ id: "model", category: "model", options: [] }, thinking("high", ["low", "high"])])
    void applyAcpThoughtLevel(provider, "kimi", null)
    expect(acpReasoningCapability("kimi", null, () => KIMI_TOML)).toEqual({ levels: ["low", "high"], defaultLevel: "high", ultra: "fanout" })
    expect(acpReasoningCapability("cursor", null, () => KIMI_TOML)).toBeNull()
  })

  it("sets session/set_config_option once for a new level, the deepest for «Ультракод», never an unknown value", async () => {
    const { provider, setSessionConfigOption } = fakeProvider([thinking("max", ["low", "high", "max"])])
    expect(await applyAcpThoughtLevel(provider, "kimi", { level: "low", ultra: false })).toBe("low")
    expect(setSessionConfigOption).toHaveBeenLastCalledWith({ sessionId: "s1", configId: "thinking", value: "low" })
    expect(await applyAcpThoughtLevel(provider, "kimi", { level: "low", ultra: false })).toBeNull()
    expect(await applyAcpThoughtLevel(provider, "kimi", { level: null, ultra: true })).toBe("max")
    // medium is not offered: the nearest lower one.
    expect(await applyAcpThoughtLevel(provider, "kimi", { level: "medium", ultra: false })).toBe("low")
    expect(setSessionConfigOption).toHaveBeenCalledTimes(3)
    // The current value is not re-sent; nothing at all without a level.
    const fresh = fakeProvider([thinking("max", ["low", "high", "max"])])
    expect(await applyAcpThoughtLevel(fresh.provider, "kimi", { level: "max", ultra: false })).toBeNull()
    expect(await applyAcpThoughtLevel(fresh.provider, "kimi", { level: null, ultra: false })).toBeNull()
    expect(fresh.setSessionConfigOption).not.toHaveBeenCalled()
  })

  it("reads a model's own levels from config.toml, by full key or its last part", () => {
    expect(kimiConfigReasoning(KIMI_TOML, "kimi-code/kimi-for-coding-highspeed")).toEqual({ levels: ["on"], defaultLevel: "on", ultra: null })
    expect(kimiConfigReasoning(KIMI_TOML, "kimi-for-coding")?.levels).toEqual(["low", "high", "max"])
    expect(kimiConfigReasoning(KIMI_TOML, "unknown")).toBeNull()
    expect(acpReasoningCapability("kimi", "kimi-code/kimi-for-coding-highspeed", () => KIMI_TOML)?.levels).toEqual(["on"])
  })

  it("keeps a session/new answer for the model the session was created with, not for the model switched to", async () => {
    // Created on the default model (efforts), switched to highspeed (only «on»): «high» must not be sent.
    rememberThoughtOption("kimi", thinking("on", ["on"]), "kimi-code/kimi-for-coding-highspeed")
    const { provider, setSessionConfigOption } = fakeProvider([thinking("max", ["low", "high", "max"])], "s1", "kimi-code/kimi-for-coding")
    expect(await applyAcpThoughtLevel(provider, "kimi", { level: "high", ultra: false }, undefined, "kimi-code/kimi-for-coding-highspeed")).toBe("on")
    expect(setSessionConfigOption).toHaveBeenCalledWith({ sessionId: "s1", configId: "thinking", value: "on" })
    // The answer is still kept for the model it described.
    expect(acpReasoningCapability("kimi", "kimi-code/kimi-for-coding", () => null)?.levels).toEqual(["low", "high", "max"])
    expect(acpReasoningCapability("kimi", "kimi-code/kimi-for-coding-highspeed", () => null)?.levels).toEqual(["on"])
  })

  it("returns to the session's own level when the chat goes back to «По умолчанию»", async () => {
    const { provider, setSessionConfigOption } = fakeProvider([thinking("max", ["low", "high", "max"])])
    expect(await applyAcpThoughtLevel(provider, "kimi", { level: "low", ultra: false })).toBe("low")
    expect(await applyAcpThoughtLevel(provider, "kimi", { level: null, ultra: false })).toBe("max")
    expect(setSessionConfigOption).toHaveBeenLastCalledWith({ sessionId: "s1", configId: "thinking", value: "max" })
    expect(await applyAcpThoughtLevel(provider, "kimi", { level: null, ultra: false })).toBeNull()
    // «Ультракод» keeps a chosen level; without one it runs at the deepest.
    expect(await applyAcpThoughtLevel(provider, "kimi", { level: "high", ultra: true })).toBe("high")
    expect(await applyAcpThoughtLevel(provider, "kimi", { level: null, ultra: false })).toBe("max")
    expect(setSessionConfigOption).toHaveBeenCalledTimes(4)
  })

  it("finds the option by category or id only", () => {
    expect(findThoughtOption([{ id: "mode", options: [] }])).toBeNull()
    expect(findThoughtOption("nope")).toBeNull()
    expect(findThoughtOption([thinking("on", ["off", "on"])])?.id).toBe("thinking")
  })
})
