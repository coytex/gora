/**
 * End-to-end proof of the Студия engine runtime against the real rootless agent Docker. Run it on the QA stand only, with a
 * throwaway profile folder and an in-memory registry: it never reads the production profile or database.
 *
 *   GORA_STUDIO_E2E_PROFILE=/srv/gora/qa/studio-e2e GORA_STUDIO_ENV=qa \
 *   DOCKER_HOST=unix:///run/user/999/docker.sock GORA_AGENT_DOCKER_ADDR=172.21.0.1 GORA_AGENT_DOCKER_PORTS=20000-20999 \
 *     npx tsx scripts/studio-engines-e2e.ts [--image]
 *
 * It installs speaches with its default models, checks the container (labels, limits, no restart policy, no key in `docker
 * inspect`, port bound to the agent Docker address, 403 without the key), makes a Russian paragraph with a local voice and
 * transcribes it, waits for the idle stop and the restart on demand, then removes the engine and shows nothing is left.
 * With `--image` it also installs sd.cpp (a 5 GB download, minutes of CPU) and makes one 512 px picture.
 */
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createLocalAdapter } from "../src/main/lib/studio/adapters/local"
import { memoryEnginesStore } from "../src/main/lib/studio/engines/registry"
import { createStudioEngines } from "../src/main/lib/studio/engines/service"
import type { StudioModel } from "../src/shared/studio"

const profile = process.env.GORA_STUDIO_E2E_PROFILE
if (!profile || !process.env.GORA_STUDIO_ENV || process.env.GORA_STUDIO_ENV !== "qa") {
  console.error("Set GORA_STUDIO_E2E_PROFILE to a throwaway folder and GORA_STUDIO_ENV=qa. This script never runs against production.")
  process.exit(2)
}
if (/^\/srv\/gora\/profile\/?$/.test(profile)) { console.error("Refusing to use the production profile."); process.exit(2) }
mkdirSync(profile, { recursive: true })
const withImage = process.argv.includes("--image")

const say = (title: string, value?: unknown) => console.log(`\n== ${title}${value === undefined ? "" : `\n${typeof value === "string" ? value : JSON.stringify(value, null, 2)}`}`)
const docker = (...args: string[]) => { try { return execFileSync("docker", args, { encoding: "utf8" }).trim() } catch (e) { return `(${(e as Error).message.split("\n")[0]})` } }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const ok = (name: string, pass: boolean, detail?: unknown) => { console.log(`  ${pass ? "PASS" : "FAIL"} ${name}${detail === undefined ? "" : ` ${JSON.stringify(detail)}`}`); if (!pass) process.exitCode = 1 }

const engines = createStudioEngines({ profileDir: profile, store: memoryEnginesStore(), lmPorts: () => new Set() })
const adapter = createLocalAdapter({ id: "local-server", target: "server", engines })

async function waitFor(id: string, done: (state: string) => boolean, label: string): Promise<void> {
  let last = ""
  for (;;) {
    const status = (await engines.overview()).engines.find((e) => e.id === id)!
    const p = status.progress
    const line = `${status.state}${p ? ` ${p.phase} ${p.bytes}/${p.total ?? "?"} ${p.bytesPerSec ?? 0} B/s eta=${p.etaSec ?? "?"}` : ""}`
    if (line !== last) { console.log(`  ${label}: ${line}`); last = line }
    if (done(status.state)) { if (status.state === "error") throw new Error(`${id}: ${status.error?.code} ${status.error?.message}`); return }
    await sleep(1500)
  }
}

async function main() {
  say("host", (await engines.overview()).host)
  await engines.reconcile()

  say("install speaches")
  await engines.install("speaches")
  await waitFor("speaches", (s) => s === "ready" || s === "error", "install")
  const overview = await engines.overview()
  const speaches = overview.engines.find((e) => e.id === "speaches")!
  say("status", { state: speaches.state, models: speaches.models.filter((m) => m.state !== "absent").map((m) => `${m.id} ${m.state} ${m.diskBytes}`), usage: speaches.usage, limits: speaches.limits })

  const container = process.env.GORA_STUDIO_ENV === "qa" ? "gora-se-qa-speaches" : "gora-se-speaches"
  const inspect = docker("inspect", "--format", "{{json .HostConfig}}", container)
  const config = docker("inspect", "--format", "{{json .Config.Env}}", container)
  ok("only gora-se-* engine containers carry the studio label", docker("ps", "-a", "--filter", "label=gora.studio-engine", "--format", "{{.Names}}").split("\n").every((n) => n.startsWith("gora-se-")))
  ok("no restart policy", /"RestartPolicy":\{"Name":"(no)?"/.test(inspect), inspect.match(/"RestartPolicy":\{[^}]*\}/)?.[0])
  ok("memory capped, swap equal", /"Memory":8589934592,/.test(inspect) && /"MemorySwap":8589934592/.test(inspect))
  ok("capabilities dropped", /"CapDrop":\["ALL"\]/.test(inspect))
  ok("port bound to the agent Docker address", new RegExp(`"HostIp":"${process.env.GORA_AGENT_DOCKER_ADDR}"`).test(inspect))
  ok("docker inspect shows no key", !/API_KEY/.test(config), config)
  ok("/srv/models untouched", !inspect.includes("/srv/models"))

  const lease = await engines.acquire("speaches")
  const noKey = await fetch(`${lease.baseUrl}/v1/models`).then((r) => r.status).catch(() => 0)
  ok("the engine refuses a call without the key", noKey === 403 || noKey === 401, noKey)
  lease.release()

  const models = await adapter.listModels("", "audio")
  const voice = models.find((m: StudioModel) => m.audioKind === "speech")
  if (!voice) throw new Error("no speech model offered")
  const text = "Здравствуйте. Это проверка локального синтеза речи в Студии Гора. Мы говорим около десяти секунд, чтобы потом распознать это обратно."
  const started = Date.now()
  const speech = await adapter.submit("", voice, { prompt: text, count: 1, kind: "audio", audioKind: "speech", voice: null, language: "ru", speed: null, instructions: null, lyrics: null, instrumental: null, format: "wav", timestamps: "none", diarize: false, timeoutMs: 5 * 60_000 }, { images: [], audio: null }, new AbortController().signal)
  if (speech.state !== "done") throw new Error("speech pending")
  const file = speech.files[0]!
  const bytes = file.kind === "bytes" ? file.bytes : null
  ok("speech returned audio", !!bytes && bytes.length > 20_000, { ms: Date.now() - started, bytes: bytes?.length })
  if (bytes) {
    const wavPath = join(profile, "e2e-speech.wav")
    writeFileSync(wavPath, bytes)
    const asr = (await adapter.listModels("", "transcript"))[0]
    const result = await adapter.submit("", asr!, { prompt: "", count: 1, kind: "transcript", audioKind: null, voice: null, language: "ru", speed: null, instructions: null, lyrics: null, instrumental: null, format: null, timestamps: "segments", diarize: false, timeoutMs: 10 * 60_000 }, { images: [], audio: { mime: "audio/wav", path: wavPath, durationSec: null, offsetSec: 0 } }, new AbortController().signal)
    if (result.state !== "done" || !result.transcript) throw new Error("no transcript")
    say("transcript", { text: result.transcript.text, segments: result.transcript.segments.length })
    ok("transcript has Russian words", /проверк|синтез|Студи/i.test(result.transcript.text))
  }

  say("idle stop")
  await engines.setLimits({ engineId: "speaches", idleStopSec: 20 })
  await sleep(35_000)
  ok("the container stopped by itself", docker("inspect", "--format", "{{.State.Running}}", container) === "false")
  const again = await engines.acquire("speaches")
  ok("the next job starts it again", docker("inspect", "--format", "{{.State.Running}}", container) === "true")
  again.release()

  if (withImage) {
    say("install sd.cpp (large)")
    await engines.install("sdcpp")
    await waitFor("sdcpp", (s) => s === "ready" || s === "error", "install")
    const image = (await adapter.listModels("", "image"))[0]!
    const t0 = Date.now()
    const picture = await adapter.submit("", image, { prompt: "a red bicycle leaning on a brick wall, photo", count: 1, kind: "image", audioKind: null, voice: null, language: null, speed: null, instructions: null, lyrics: null, instrumental: null, format: null, timestamps: "none", diarize: false, timeoutMs: 20 * 60_000, aspectRatio: "1:1", resolution: "512", seed: 1 }, { images: [], audio: null }, new AbortController().signal)
    ok("an image came back", picture.state === "done" && picture.files.length === 1, { seconds: Math.round((Date.now() - t0) / 1000) })
    await engines.remove("sdcpp", true)
  }

  say("remove (with image)")
  await engines.remove("speaches", true)
  say("after removal", {
    containers: docker("ps", "-a", "--filter", "label=gora.studio-engine", "--format", "{{.Names}}") || "none",
    folder: existsSync(join(profile, "studio-engines", "speaches")),
    image: docker("images", "--filter", "reference=ghcr.io/speaches-ai/speaches", "--format", "{{.ID}}") || "none",
  })
}

main().catch((error) => { console.error("\nFAILED:", error); process.exitCode = 1 }).finally(() => { engines.dispose() })
