/**
 * The `docker run` arguments of a llama.cpp server container for a model.
 * Pure: the caller supplies paths, address and limits.
 */
import type { LocalModelRecord } from "./types"

/** The official llama.cpp server image, pinned to one release (pulled once). */
export const LLAMA_CPP_IMAGE = "ghcr.io/ggml-org/llama.cpp:server-b11669"
export const CONTAINER_PREFIX = "gora-lm-"
export const LABEL_MODEL = "gora.local-model"
/** Port llama-server listens on inside the container. */
export const INNER_PORT = 8080
export const CONTAINER_MODELS_DIR = "/models"

export const containerNameFor = (id: string) => `${CONTAINER_PREFIX}${id}`

export interface RunArgsInput {
  record: Pick<LocalModelRecord, "id" | "files" | "alias" | "contextSize" | "threads" | "port" | "memLimitBytes" | "image">
  /** Host folder with the model's files (mounted read-only). */
  modelDir: string
  /** Address the published port binds to (the agent Docker address). */
  bindAddress: string
}

export function buildRunArgs({ record, modelDir, bindAddress }: RunArgsInput): string[] {
  const first = record.files[0]
  if (!first) throw new Error("A model needs at least one file")
  const memory = String(Math.max(Math.round(record.memLimitBytes), 256 * 1024 * 1024))
  return [
    "run", "-d",
    "--name", containerNameFor(record.id),
    "--restart", "unless-stopped",
    "--label", `${LABEL_MODEL}=${record.id}`,
    // Never reaped by the agent Docker's 24 h / 7 d cleanup.
    "--label", "gora.keep=true",
    // Hard memory cap, and no swap on top of it.
    "--memory", memory,
    "--memory-swap", memory,
    "-p", `${bindAddress}:${record.port}:${INNER_PORT}`,
    "-v", `${modelDir}:${CONTAINER_MODELS_DIR}:ro`,
    record.image,
    "-m", `${CONTAINER_MODELS_DIR}/${first.name}`,
    "--alias", record.alias,
    "--host", "0.0.0.0",
    "--port", String(INNER_PORT),
    "-t", String(record.threads),
    "-c", String(record.contextSize),
    "-np", "1",
    "--jinja",
  ]
}
