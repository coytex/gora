/**
 * Runtime settings of the Blender MCP server, read from the environment Gora
 * puts in its stdio config (builtin-servers.ts). Pure: nothing here starts a
 * process, so tests can build a runtime around a fake `blender` script.
 */
import { existsSync, mkdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"

export interface BlenderRuntime {
  /** The `blender` executable. */
  binary: string
  /** Extra shared libraries for the Blender process only (LD_LIBRARY_PATH), when the image lacks some. */
  libDir: string | null
  /** The tools folder (versions + libs): readable by the MCP's file arguments. */
  toolsRoot: string
  /** The project folder: the only place the MCP's file arguments may write. */
  projectDir: string
  /** `<project>/blender`: scenes, previews, exports, renders, jobs. */
  blenderDir: string
  /** Blender's per-user config/scripts folder (never the owner's home). */
  userDir: string
  /** Where the bridge scripts are written (content-addressed). */
  bridgeDir: string
  /** Cross-process CPU slots for renders. */
  slotsDir: string
  threads: number
  maxConcurrentRenders: number
  /** Machine-wide cap on live scene Blenders (all sessions); default 6. */
  maxLiveProcesses?: number
  /** How long render_preview waits for a render slot before answering "busy"; default 10 s. */
  slotWaitMs?: number
  idleMs: number
  startTimeoutMs: number
  /** Default and hard caps for one call. */
  defaultTimeoutMs: number
  maxTimeoutMs: number
}

export class BlenderConfigError extends Error {}

function positiveInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const value = Number.parseInt(raw ?? "", 10)
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback
}

export function loadBlenderRuntime(env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): BlenderRuntime {
  const binary = env.GORA_BLENDER_BIN?.trim()
  if (!binary) throw new BlenderConfigError("GORA_BLENDER_BIN is not set: Blender is not installed for this Gora.")
  if (!existsSync(binary)) throw new BlenderConfigError(`Blender executable not found: ${binary}`)
  const projectRaw = env.GORA_BLENDER_PROJECT_DIR?.trim() || cwd
  const projectDir = resolve(projectRaw)
  if (projectDir === "/" || projectDir === resolve(env.HOME ?? "/nonexistent-home")) {
    throw new BlenderConfigError(`No project folder: "${projectDir}" is too broad. Run the agent from a project folder.`)
  }
  const toolsRoot = resolve(env.GORA_BLENDER_TOOLS?.trim() || dirname(dirname(binary)))
  const libDir = env.GORA_BLENDER_LIBS?.trim() && existsSync(env.GORA_BLENDER_LIBS) ? resolve(env.GORA_BLENDER_LIBS) : null
  const scratch = join(tmpdir(), `gora-blender-${process.getuid?.() ?? "u"}`)
  const userDir = join(toolsRoot, "user")
  try {
    mkdirSync(userDir, { recursive: true })
  } catch {
    // Read-only tools folder: Blender then falls back to its defaults.
  }
  return {
    binary,
    libDir,
    toolsRoot,
    projectDir,
    blenderDir: join(projectDir, "blender"),
    userDir,
    bridgeDir: join(scratch, "bridge"),
    slotsDir: join(toolsRoot, "slots"),
    threads: positiveInt(env.GORA_BLENDER_THREADS, 4, 1, 16),
    maxConcurrentRenders: positiveInt(env.GORA_BLENDER_MAX_RENDERS, 2, 1, 8),
    maxLiveProcesses: positiveInt(env.GORA_BLENDER_MAX_PROCESSES, 6, 1, 32),
    slotWaitMs: positiveInt(env.GORA_BLENDER_SLOT_WAIT_SECONDS, 10, 0, 120) * 1000,
    idleMs: positiveInt(env.GORA_BLENDER_IDLE_SECONDS, 300, 1, 3600) * 1000,
    startTimeoutMs: positiveInt(env.GORA_BLENDER_START_TIMEOUT_SECONDS, 60, 1, 300) * 1000,
    defaultTimeoutMs: positiveInt(env.GORA_BLENDER_TIMEOUT_SECONDS, 60, 1, 600) * 1000,
    maxTimeoutMs: positiveInt(env.GORA_BLENDER_MAX_TIMEOUT_SECONDS, 300, 1, 1800) * 1000,
  }
}
