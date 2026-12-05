import { describe, expect, it } from "vitest"
import { isLocalBaseUrl, manualConnections } from "../manual"

describe("manual connections", () => {
  it("recognises servers on this machine or network", () => {
    for (const url of ["http://qwen38-27b:8080/v1", "http://localhost:11434/v1", "http://127.0.0.1:8080/v1", "http://192.168.1.5:8080/v1", "http://172.21.0.1:20999/v1", "http://10.0.0.2/v1", "http://host.docker.internal:8080/v1"]) {
      expect(isLocalBaseUrl(url), url).toBe(true)
    }
    for (const url of ["https://api.openai.com/v1", "https://openrouter.ai/api/v1", "http://8.8.8.8/v1", "not a url"]) expect(isLocalBaseUrl(url), url).toBe(false)
  })

  it("leaves out connections the manager created", () => {
    const row = (id: string, baseUrl: string) => ({ id, name: id, baseUrl, models: [], enabled: true })
    const all = [row("openai:1", "http://qwen38-27b:8080/v1"), row("openai:2", "http://172.21.0.1:20999/v1"), row("openai:3", "https://api.openai.com/v1")]
    expect(manualConnections(all, new Set(["openai:2"])).map((c) => c.id)).toEqual(["openai:1"])
  })
})
