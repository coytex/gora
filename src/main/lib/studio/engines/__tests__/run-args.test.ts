import { describe, expect, it } from "vitest"
import { buildEngineRun, containerNameFor, tamperedFields, type EngineRunInput } from "../run-args"
import { parseRunArgs } from "./fakes"

const ROOT = "/srv/gora/profile/studio-engines"
const input: EngineRunInput = {
  engineId: "speaches", env: "prod", image: "ghcr.io/speaches-ai/speaches@sha256:21e3", memoryBytes: 8 * 1024 ** 3, threads: 4, cgroupCpu: true,
  bindAddress: "172.21.0.1", port: 20999, innerPort: 8000, root: ROOT,
  mounts: [{ host: `${ROOT}/speaches/hf`, container: "/home/ubuntu/.cache/huggingface", readOnly: false }],
  keyFile: `${ROOT}/speaches/secret/key`, readOnlyRoot: false, envVars: { WHISPER__CPU_THREADS: "4" }, command: ["sh", "-c", "API_KEY=$(cat /run/key) exec uvicorn --factory speaches.main:create_app"],
}

describe("engine docker run argv", () => {
  it("matches the golden argv", () => {
    const { args, name } = buildEngineRun(input)
    expect(name).toBe("gora-se-speaches")
    const hash = args.find((a) => a.startsWith("gora.studio-hash="))!
    expect(args).toEqual([
      "run", "-d", "--name", "gora-se-speaches",
      "--label", "gora.studio-engine=speaches", "--label", "gora.keep=true", "--label", "gora.studio-env=prod", "--label", hash,
      "--memory", String(8 * 1024 ** 3), "--memory-swap", String(8 * 1024 ** 3), "--cpus", "4", "--cpu-shares", "256", "--pids-limit", "512",
      "--cap-drop", "ALL", "--cap-add", "DAC_OVERRIDE", "--security-opt", "no-new-privileges", "--user", "0:0",
      "-e", "WHISPER__CPU_THREADS=4",
      "-p", "172.21.0.1:20999:8000",
      "-v", `${ROOT}/speaches/hf:/home/ubuntu/.cache/huggingface`,
      "-v", `${ROOT}/speaches/secret/key:/run/key:ro`,
      "ghcr.io/speaches-ai/speaches@sha256:21e3", "sh", "-c", "API_KEY=$(cat /run/key) exec uvicorn --factory speaches.main:create_app",
    ])
  })

  it("binds the port to the agent Docker address only, mounts the key read-only and puts no key in env or argv", () => {
    const { args } = buildEngineRun(input)
    const port = args[args.indexOf("-p") + 1]!
    expect(port.startsWith("172.21.0.1:")).toBe(true)
    expect(args).toContain(`${ROOT}/speaches/secret/key:/run/key:ro`)
    expect(args.join(" ")).not.toMatch(/API_KEY=[0-9a-f]{16}/)
    expect(args.join(" ")).not.toContain("/srv/models")
    expect(args).not.toContain("--restart")
  })

  it("omits --cpus when the daemon cannot enforce it, and adds read-only root when asked", () => {
    expect(buildEngineRun({ ...input, cgroupCpu: false }).args).not.toContain("--cpus")
    const ro = buildEngineRun({ ...input, readOnlyRoot: true }).args
    expect(ro).toEqual(expect.arrayContaining(["--read-only", "--tmpfs", "/tmp"]))
  })

  it("names qa containers apart from production ones", () => {
    expect(containerNameFor("qa", "sdcpp")).toBe("gora-se-qa-sdcpp")
    expect(buildEngineRun({ ...input, env: "qa" }).args).toEqual(expect.arrayContaining(["gora.studio-env=qa"]))
  })

  it("refuses a secret in the environment, a mount outside the engines root and a missing bind address", () => {
    expect(() => buildEngineRun({ ...input, envVars: { API_KEY: "x" } })).toThrow()
    expect(() => buildEngineRun({ ...input, envVars: { HF_TOKEN: "x" } })).toThrow()
    expect(() => buildEngineRun({ ...input, mounts: [{ host: "/srv/models", container: "/models", readOnly: true }] })).toThrow()
    expect(() => buildEngineRun({ ...input, mounts: [{ host: `${ROOT}/../elsewhere`, container: "/x", readOnly: true }] })).toThrow()
    expect(() => buildEngineRun({ ...input, mounts: [{ host: "/srv/models/x", container: "/models", readOnly: true }], root: "/srv/models" })).toThrow()
    expect(() => buildEngineRun({ ...input, bindAddress: "" })).toThrow()
  })

  it("the hash changes with the settings (so a changed limit is a different container)", () => {
    const a = buildEngineRun(input).expect.labels["gora.studio-hash"]
    const b = buildEngineRun({ ...input, memoryBytes: 4 * 1024 ** 3 }).expect.labels["gora.studio-hash"]
    expect(a).not.toBe(b)
  })

  it("a container made from the argv is untouched, and each change is detected", () => {
    const { args, expect: want } = buildEngineRun(input)
    const info = parseRunArgs(args)
    expect(tamperedFields(info, want)).toEqual([])
    expect(tamperedFields({ ...info, memory: 1 }, want)).toContain("memory")
    expect(tamperedFields({ ...info, capDrop: [] }, want)).toContain("capabilities")
    expect(tamperedFields({ ...info, binds: [...info.binds, "/srv/models:/m"] }, want)).toContain("mounts")
    expect(tamperedFields({ ...info, restartPolicy: "always" }, want)).toContain("restart-policy")
    expect(tamperedFields({ ...info, ports: { "8000/tcp": [{ ip: "0.0.0.0", port: 20999 }] } }, want)).toContain("ports")
    expect(tamperedFields({ ...info, labels: { ...info.labels, "gora.studio-hash": "x" } }, want)).toContain("label:gora.studio-hash")
  })
})
