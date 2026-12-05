/**
 * End-to-end proof of the local model manager against the real agent Docker:
 * install a tiny GGUF, chat with it, remove it, show nothing remains. Uses a
 * temp models folder, an in-memory registry and a temp credentials file (the
 * production stores are never touched).
 *
 *   DOCKER_HOST=unix://… GORA_AGENT_DOCKER_ADDR=172.21.0.1 GORA_AGENT_DOCKER_PORTS=20000-20999 \
 *     npx tsx scripts/local-models-e2e.ts [repo] [file]
 */
import { execFileSync } from "node:child_process"
import { existsSync, mkdtempSync } from "node:fs"
import { join } from "node:path"
import { ProviderCredentialService } from "../src/main/lib/provider-credentials"
import { LocalModelRegistry, memoryRegistryStore } from "../src/main/lib/local-models/registry"
import { ServerTarget } from "../src/main/lib/local-models/server-target"
import { LocalModelsService, type ConnectionPort } from "../src/main/lib/local-models/service"

const repo = process.argv[2] ?? "bartowski/SmolLM2-135M-Instruct-GGUF"
const wanted = process.argv[3] ?? "SmolLM2-135M-Instruct-Q8_0.gguf"
const base = process.env.GORA_LOCAL_MODELS_PROOF_DIR ?? "/srv/gora/profile/tmp"
const work = mkdtempSync(join(base, "lm-proof-"))
const modelsDir = join(work, "models")
const say = (title: string, value?: unknown) => console.log(`\n== ${title}${value === undefined ? "" : `\n${typeof value === "string" ? value : JSON.stringify(value, null, 2)}`}`)
const docker = (...args: string[]) => { try { return execFileSync("docker", args, { encoding: "utf8" }).trim() } catch (e) { return `(${(e as Error).message.split("\n")[0]})` } }

const credentials = new ProviderCredentialService({
  filePath: join(work, "provider-credentials.bin"),
  safeStorage: { isEncryptionAvailable: () => true, encryptString: (v) => Buffer.from(v, "utf8"), decryptString: (b) => b.toString("utf8") },
})
const connections: ConnectionPort = {
  async save({ name, baseUrl, model }) { return (await credentials.saveOpenAICompatibleProvider({ name, baseUrl, models: [model], defaultModel: model, enabled: true, presetId: "llamacpp" })).id },
  remove: (id) => credentials.removeOpenAICompatibleProvider(id),
  async list() { return ((await credentials.getSecrets()).openaiCompatible ?? []).map((c) => ({ id: c.id, name: c.name, baseUrl: c.baseUrl, models: c.models, enabled: c.enabled })) },
}

const registry = new LocalModelRegistry(memoryRegistryStore())
const target = new ServerTarget({ registry, modelsDir })
const service = new LocalModelsService({ registry, targets: { server: target, mac: { available: async () => ({ available: false, comingSoon: true }), list: async () => [] } as never }, connections })

async function main() {
  say("targets", await service.targets())
  say("resources", await service.resources("server"))
  const detail = await service.describeRepo({ target: "server", repo, contextSize: 4096 })
  say("repo options (first 3)", { repo: detail.repo, totalParamsB: detail.totalParamsB, activeParamsB: detail.activeParamsB, options: detail.options.slice(0, 3) })
  const option = detail.options.find((o) => o.file === wanted)
  if (!option) throw new Error(`file ${wanted} not found`)

  const { id } = await service.install({ target: "server", repo, file: option.file, contextSize: 4096, threads: 4 })
  say("install started", id)
  let last = ""
  while (service.installing().length) {
    const job = service.installing()[0]!
    const p = job.progress
    const line = p ? `${p.phase} ${p.bytes}/${p.total} ${p.bytesPerSec} B/s eta=${p.etaSec}` : "starting"
    if (line !== last) { console.log(`  ${registry.get(id)?.status}: ${line}`); last = line }
    await new Promise((r) => setTimeout(r, 700))
  }
  await service.idle()
  const record = registry.get(id)!
  say("record", { status: record.status, error: record.error, port: record.port, baseUrl: record.baseUrl, toolCalls: record.toolCalls, providerId: record.providerId, memLimitGiB: record.memLimitBytes / 1024 ** 3 })
  if (record.status !== "running") throw new Error(`not running: ${record.error}`)

  say("docker inspect", docker("inspect", "--format", "name={{.Name}} restart={{.HostConfig.RestartPolicy.Name}} mem={{.HostConfig.Memory}} swap={{.HostConfig.MemorySwap}} ports={{json .HostConfig.PortBindings}} image={{.Config.Image}}", record.container))
  say("docker ps", docker("ps", "--filter", `name=${record.container}`, "--format", "{{.Names}} {{.Status}} {{.Ports}}"))
  say("connections (temp profile)", await connections.list())
  const reply = await fetch(`${record.baseUrl}/chat/completions`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: record.alias, messages: [{ role: "user", content: "Say hello in five words." }], max_tokens: 24, temperature: 0 }) })
  const body = (await reply.json()) as { choices?: Array<{ message?: { content?: string } }>; usage?: unknown }
  say(`POST ${record.baseUrl}/chat/completions -> ${reply.status}`, { content: body.choices?.[0]?.message?.content, usage: body.usage })
  const listed = (await service.list("server")).models[0]!
  say("list view", { status: listed.status, memUsedMiB: listed.runtime?.memUsedBytes ? Math.round(listed.runtime.memUsedBytes / 1048576) : null, diskBytes: listed.runtime?.diskBytes, toolCalls: listed.toolCalls, estTokPerSec: listed.tokensPerSecond })
  say("removal plan", await service.removalPlan(id))
  say("remove", await service.remove(id))
  say("after removal", {
    container: docker("ps", "-a", "--filter", `name=${record.container}`, "--format", "{{.Names}}") || "none",
    filesExist: existsSync(join(modelsDir, id)),
    registryEntries: registry.list().length,
    connections: (await connections.list()).length,
  })
}

main().catch((error) => { console.error(error); process.exit(1) })
