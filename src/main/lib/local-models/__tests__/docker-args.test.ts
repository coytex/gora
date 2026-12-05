import { describe, expect, it } from "vitest"
import { buildRunArgs, containerNameFor, LLAMA_CPP_IMAGE } from "../docker-args"

const record = {
  id: "qwen-q4-ab12", files: [{ path: "Q4/m-00001-of-00002.gguf", name: "m-00001-of-00002.gguf", size: 10, sha256: null }, { path: "Q4/m-00002-of-00002.gguf", name: "m-00002-of-00002.gguf", size: 10, sha256: null }],
  alias: "qwen-q4-ab12", contextSize: 32768, threads: 12, port: 20999, memLimitBytes: 24 * 1024 ** 3, image: LLAMA_CPP_IMAGE,
}

describe("docker args", () => {
  const args = buildRunArgs({ record, modelDir: "/srv/p/local-models/qwen-q4-ab12", bindAddress: "172.21.0.1" })
  const after = (flag: string) => args[args.indexOf(flag) + 1]

  it("runs detached, named, restarting and kept", () => {
    expect(args.slice(0, 2)).toEqual(["run", "-d"])
    expect(after("--name")).toBe(containerNameFor("qwen-q4-ab12"))
    expect(after("--restart")).toBe("unless-stopped")
    expect(args).toContain("gora.keep=true")
  })

  it("caps memory with no swap", () => {
    expect(after("--memory")).toBe(String(24 * 1024 ** 3))
    expect(after("--memory-swap")).toBe(after("--memory"))
  })

  it("publishes only the chosen port on the agent address and mounts the folder read-only", () => {
    expect(after("-p")).toBe("172.21.0.1:20999:8080")
    expect(after("-v")).toBe("/srv/p/local-models/qwen-q4-ab12:/models:ro")
    expect(args).not.toContain("--privileged")
    expect(args).not.toContain("host")
  })

  it("starts llama-server on the first part with the chosen flags, after the pinned image", () => {
    const tail = args.slice(args.indexOf(LLAMA_CPP_IMAGE) + 1)
    expect(LLAMA_CPP_IMAGE).toMatch(/^ghcr\.io\/ggml-org\/llama\.cpp:server-b\d+$/)
    expect(tail).toEqual(["-m", "/models/m-00001-of-00002.gguf", "--alias", "qwen-q4-ab12", "--host", "0.0.0.0", "--port", "8080", "-t", "12", "-c", "32768", "-np", "1", "--jinja"])
  })

  it("needs a file", () => {
    expect(() => buildRunArgs({ record: { ...record, files: [] }, modelDir: "/x", bindAddress: "1.2.3.4" })).toThrow()
  })
})
