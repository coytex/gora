/**
 * Студия engines: the one `docker run` an engine container is created with, as a pure function (golden-tested), and what the
 * container must look like afterwards (`expect`), so `reconcile` can tell a tampered container from a healthy one.
 *
 * Rules the argv enforces: labels (never reaped, owned by one environment), a hard memory cap with no swap, a CPU cap when the
 * daemon can enforce one, no capabilities, no privilege gain, the published port bound to the agent Docker address only, the
 * key as a read-only FILE mount (never env or argv), model data read-only, no restart policy (an idle stop stays stopped).
 *
 * `--cap-add DAC_OVERRIDE`: an image keeps its runtime in a home directory that only its own user may enter (speaches: /home/ubuntu is 0750),
 * and root without this one capability cannot walk into it (uvicorn: Permission denied). It acts only inside the container's user namespace.
 *
 * `--user 0:0`: in the rootless daemon container root is the unprivileged `gora` of the host, so it can read the 0400 key file
 * and write the bind-mounted cache; uid 1000 would map to a subuid that gora cannot chown to (spike 1).
 */
import { createHash } from "node:crypto"
import { assertMountsInside } from "./paths"
import { StudioFailure } from "../errors"
import type { ContainerInfo } from "./docker-ops"

export const LABEL_ENGINE = "gora.studio-engine"
export const LABEL_ENV = "gora.studio-env"
export const LABEL_HASH = "gora.studio-hash"
export const LABEL_KEEP = "gora.keep"
export const CONTAINER_KEY_PATH = "/run/key"
export const CONTAINER_MODELS_PATH = "/models"
export const CPU_SHARES = 256
export const PIDS_LIMIT = 512
export type EnvLabel = "prod" | "qa"

export const containerNameFor = (env: EnvLabel, engineId: string): string => (env === "qa" ? `gora-se-qa-${engineId}` : `gora-se-${engineId}`)

export interface EngineMount { host: string; container: string; readOnly: boolean }

export interface EngineRunInput {
  engineId: string
  env: EnvLabel
  /** `repo@sha256:…` for a pulled image, a local tag for a built one. */
  image: string
  memoryBytes: number
  threads: number
  /** Pass `--cpus`: the daemon enforces cpu limits (rootless cpu delegation present). */
  cgroupCpu: boolean
  /** The agent Docker address the port binds to. */
  bindAddress: string
  port: number
  innerPort: number
  /** Sources must sit below the engines root. */
  root: string
  mounts: EngineMount[]
  keyFile: string
  readOnlyRoot: boolean
  envVars: Record<string, string>
  command: string[]
}

export interface ContainerExpectation {
  image: string
  memory: number
  nanoCpus: number
  cpuShares: number
  pidsLimit: number
  user: string
  binds: string[]
  hostPort: number
  bindAddress: string
  innerPort: number
  readonlyRootfs: boolean
  labels: Record<string, string>
}

const SECRET_NAME = /key|secret|token|passw|credential/i

export function buildEngineRun(input: EngineRunInput): { args: string[]; expect: ContainerExpectation; name: string } {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(input.bindAddress)) throw new StudioFailure("engine-unavailable", "The agent Docker address is not set")
  if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535) throw new StudioFailure("internal", "Invalid engine port")
  for (const name of Object.keys(input.envVars)) if (SECRET_NAME.test(name)) throw new StudioFailure("internal", "A secret never goes into the container environment")
  const mounts: EngineMount[] = [...input.mounts, { host: input.keyFile, container: CONTAINER_KEY_PATH, readOnly: true }]
  assertMountsInside(input.root, mounts.map((m) => m.host))
  const memory = Math.max(Math.round(input.memoryBytes), 256 * 1024 * 1024)
  const name = containerNameFor(input.env, input.engineId)
  const binds = mounts.map((m) => `${m.host}:${m.container}${m.readOnly ? ":ro" : ""}`)
  const flags = [
    "--memory", String(memory), "--memory-swap", String(memory),
    ...(input.cgroupCpu ? ["--cpus", String(input.threads)] : []),
    "--cpu-shares", String(CPU_SHARES), "--pids-limit", String(PIDS_LIMIT),
    "--cap-drop", "ALL", "--cap-add", "DAC_OVERRIDE", "--security-opt", "no-new-privileges", "--user", "0:0",
    ...(input.readOnlyRoot ? ["--read-only", "--tmpfs", "/tmp"] : []),
    ...Object.entries(input.envVars).flatMap(([k, v]) => ["-e", `${k}=${v}`]),
    "-p", `${input.bindAddress}:${input.port}:${input.innerPort}`,
    ...mounts.flatMap((m) => ["-v", `${m.host}:${m.container}${m.readOnly ? ":ro" : ""}`]),
    input.image, ...input.command,
  ]
  // The hash covers everything that decides how the container behaves; reconcile recomputes it from the registry.
  const hash = createHash("sha256").update(JSON.stringify([name, input.engineId, input.env, flags])).digest("hex").slice(0, 16)
  const args = [
    "run", "-d", "--name", name,
    "--label", `${LABEL_ENGINE}=${input.engineId}`, "--label", `${LABEL_KEEP}=true`, "--label", `${LABEL_ENV}=${input.env}`, "--label", `${LABEL_HASH}=${hash}`,
    ...flags,
  ]
  return {
    args,
    name,
    expect: {
      image: input.image, memory, nanoCpus: input.cgroupCpu ? input.threads * 1e9 : 0, cpuShares: CPU_SHARES, pidsLimit: PIDS_LIMIT, user: "0:0",
      binds: [...binds].sort(), hostPort: input.port, bindAddress: input.bindAddress, innerPort: input.innerPort, readonlyRootfs: input.readOnlyRoot,
      labels: { [LABEL_ENGINE]: input.engineId, [LABEL_ENV]: input.env, [LABEL_HASH]: hash, [LABEL_KEEP]: "true" },
    },
  }
}

/** What differs between a container and what we created it as (empty = untouched). `docker update` and a re-created container change these. */
export function tamperedFields(info: ContainerInfo, expect: ContainerExpectation): string[] {
  const bad: string[] = []
  if (info.image !== expect.image) bad.push("image")
  if (info.memory !== expect.memory || info.memorySwap !== expect.memory) bad.push("memory")
  if (info.nanoCpus !== expect.nanoCpus) bad.push("cpus")
  if (info.cpuShares !== expect.cpuShares) bad.push("cpu-shares")
  if (info.pidsLimit !== expect.pidsLimit) bad.push("pids")
  if (!info.capDrop.map((c) => c.toUpperCase()).includes("ALL")) bad.push("capabilities")
  if (!info.securityOpt.some((o) => o.startsWith("no-new-privileges"))) bad.push("no-new-privileges")
  if (info.user !== expect.user) bad.push("user")
  if (JSON.stringify([...info.binds].sort()) !== JSON.stringify(expect.binds)) bad.push("mounts")
  if (info.readonlyRootfs !== expect.readonlyRootfs) bad.push("read-only")
  if (info.restartPolicy && info.restartPolicy !== "no") bad.push("restart-policy")
  const bindings = Object.values(info.ports).flat()
  if (bindings.length !== 1 || bindings[0]!.port !== expect.hostPort || bindings[0]!.ip !== expect.bindAddress) bad.push("ports")
  for (const [key, value] of Object.entries(expect.labels)) if (info.labels[key] !== value) bad.push(`label:${key}`)
  return bad
}
