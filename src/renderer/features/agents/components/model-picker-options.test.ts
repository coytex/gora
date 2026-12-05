import { describe, expect, it } from "vitest"
import { familyVariant, groupModelFamilies, isLocalEndpoint, reasoningLabel } from "./model-picker-options"

describe("model picker options", () => {
  it("shows each Codex model once and moves its levels to the reasoning control", () => {
    const families = groupModelFamilies([
      { id: "gpt-6-luna[xhigh]", name: "6 Luna (xhigh)" },
      { id: "gpt-6-luna[low]", name: "6 Luna (low)" },
      { id: "gpt-6-luna[medium]", name: "6 Luna (medium)" },
      { id: "gpt-6.1-sol", name: "6.1 Sol" },
      { id: "gpt-6.1-sol[high]", name: "6.1 Sol (high)" },
    ])
    expect(families?.map((f) => f.name)).toEqual(["GPT-6 Luna", "GPT-6.1 Sol"])
    expect(families?.[0]!.variants.map((v) => reasoningLabel(v.level))).toEqual(["Низкий", "Средний", "Очень высокий"])
    expect(families?.[1]!.variants.map((v) => reasoningLabel(v.level))).toEqual(["По умолчанию", "Высокий"])
  })

  it("keeps the reasoning level when switching models, else falls back to medium, plain, then the lightest", () => {
    const [luna, sol] = groupModelFamilies([
      { id: "gpt-6-luna[low]", name: "6 Luna (low)" },
      { id: "gpt-6-luna[medium]", name: "6 Luna (medium)" },
      { id: "gpt-6.1-sol", name: "6.1 Sol" },
      { id: "gpt-6.1-sol[high]", name: "6.1 Sol (high)" },
    ])!
    expect(familyVariant(luna!, "low").id).toBe("gpt-6-luna[low]")
    expect(familyVariant(luna!, "xhigh").id).toBe("gpt-6-luna[medium]")
    expect(familyVariant(sol!, "low").id).toBe("gpt-6.1-sol")
    expect(familyVariant(sol!, "high").id).toBe("gpt-6.1-sol[high]")
  })

  it("names a family without the level its first catalog name carries", () => {
    const [family] = groupModelFamilies([{ id: "gpt-6-luna[minimal]", name: "6 Luna (minimal)" }, { id: "gpt-6-luna[high]", name: "6 Luna (high)" }])!
    expect(family!.name).toBe("GPT-6 Luna")
  })

  it("keeps the flat list when ids cannot be split unambiguously", () => {
    expect(groupModelFamilies([{ id: "x[thinking=true]", name: "X" }, { id: "x", name: "X" }])).toBeNull()
    expect(groupModelFamilies([{ id: "gpt-5/high", name: "A" }, { id: "gpt-5[high]", name: "B" }])).toBeNull()
  })

  it("treats this server's containers, localhost, the LAN and a tailnet as Local, and public APIs as not", () => {
    for (const url of ["http://lfm25-24b:8080/v1", "http://localhost:11434/v1", "http://127.0.0.1:8095/v1", "http://192.168.1.20:8080/v1",
      "http://10.0.0.5/v1", "http://172.20.0.3:8080/v1", "http://100.101.102.103:8080/v1", "http://gpu-box.local:8000/v1", "http://[::1]:8080/v1"]) {
      expect(isLocalEndpoint(url), url).toBe(true)
    }
    for (const url of ["https://api.openai.com/v1", "https://openrouter.ai/api/v1", "http://8.8.8.8/v1", "http://172.32.0.1/v1", "not a url"]) {
      expect(isLocalEndpoint(url), url).toBe(false)
    }
  })
})
