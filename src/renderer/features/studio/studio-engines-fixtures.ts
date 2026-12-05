import type { StudioEngineModelSpec, StudioEngineSpec, StudioEngineStatus } from "../../../shared/studio-engines"

const GB = 2 ** 30

export const modelSpec = (patch: Partial<StudioEngineModelSpec> = {}): StudioEngineModelSpec => ({
  id: "whisper-turbo", kind: "transcript", audioKind: null, label: "Whisper turbo", descriptionKey: "studioEngines.test.unknownDescription", languages: ["ru", "en"], voices: [],
  source: { type: "speaches", id: "deepdml/faster-whisper-large-v3-turbo-ct2" }, diskBytes: 1.6 * GB, ramBytes: 3 * GB, license: "MIT", commercialOk: true, tier: "default",
  speed: { realTimeFactor: 5.4, secondsPerItem: null, measured: true }, ...patch,
})
export const spec = (patch: Partial<StudioEngineSpec> = {}): StudioEngineSpec => ({
  id: "speaches", target: "server", runtime: "docker", api: "openai-audio", kinds: ["audio", "transcript"], image: { ref: "x", digest: "sha256:1" }, innerPort: 8000,
  defaults: { memoryBytes: 8 * GB, threads: 4, idleStopSec: 900 }, lane: "light",
  models: [modelSpec(), modelSpec({ id: "piper-irina", kind: "audio", audioKind: "speech", label: "Piper Irina", commercialOk: false, license: "Unknown", tier: "light", speed: { realTimeFactor: null, secondsPerItem: 240, measured: false } })],
  ...patch,
})
export const status = (patch: Partial<StudioEngineStatus> = {}): StudioEngineStatus => ({
  id: "speaches", target: "server", runtime: "docker", state: "ready", progress: null,
  models: [{ id: "whisper-turbo", state: "ready", diskBytes: 1.6 * GB, error: null }, { id: "piper-irina", state: "absent", diskBytes: 0, error: null }],
  limits: { memoryBytes: 8 * GB, threads: 4, idleStopSec: 900 },
  usage: { diskBytes: 2 * GB, memoryBytes: 2 * GB, cpuPercent: 120, lastUsedAt: new Date(2026, 10, 27, 14, 5).getTime() },
  preflight: { ok: true, reasonKey: null }, error: null, ...patch,
})
