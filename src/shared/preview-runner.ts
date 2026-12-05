/**
 * The preview runner's wire types and constants: «Запустить превью» starts a
 * project's dev server on the Gora server (src/main/lib/preview-runner/), so
 * someone who never opens a terminal presses one button and the preview shows
 * the app.
 *
 * The server sends codes and parameters, never sentences: every client turns
 * them into text in its own language (chat.preview.runner.* in the packs).
 */

/** Ports the runner hands out. Inside the preview's project-port rule; not used by common dev defaults. */
export const PREVIEW_RUNNER_PORT_MIN = 5300
export const PREVIEW_RUNNER_PORT_MAX = 5399
/** A started preview nobody looked at for this long is stopped. */
/** A preview nobody looks at (no viewer, no proxied request) is stopped after this many minutes; settable, see PreviewRunnerLimits. */
export const PREVIEW_RUNNER_IDLE_MINUTES = 10
/** Running previews of one project at the same time; a new start evicts the oldest idle one, or is refused when all are in use. */
export const PREVIEW_RUNNER_MAX_PER_PROJECT = 3
/** A viewer (an open preview pane) pings the status every few seconds up to a minute apart; unseen for this long it is gone. */
export const PREVIEW_RUNNER_VIEWER_TTL_MS = 150_000
/** A proxied request counts as a looker for this long (protects a preview from eviction); it resets the idle clock for good. */
export const PREVIEW_RUNNER_PROXY_TTL_MS = 20_000
/** Where the dev server binds: the preview proxy connects to this machine's loopback only. */
export const PREVIEW_RUNNER_BIND_HOST = "127.0.0.1"
/** The saved recipe, inside the project (committable; no secrets: env holds names only). */
export const PREVIEW_RECIPE_PATH = ".gora/preview.json"
/** The project run guide: how to start the project (maintained by agents; unlike the recipe it is prose). */
export const PROJECT_RUN_GUIDE_PATH = ".gora/RUN.md"

export type PreviewRunnerPhase =
  | "idle"
  | "detecting"
  | "installing"
  | "starting"
  | "waiting"
  | "asking-ai"
  | "running"
  | "failed"
  | "stopped"
  | "nothing"

/** Phases in which a start is in flight (the progress state). */
export const PREVIEW_RUNNER_BUSY_PHASES: readonly PreviewRunnerPhase[] = ["detecting", "installing", "starting", "waiting", "asking-ai"]

export type PreviewStepCode = "detect" | "install" | "start" | "wait" | "ai-look" | "ai-run" | "ai-check"

export interface PreviewStepInfo {
  code: PreviewStepCode
  /** `port`, `manager` (npm, pnpm, ...), `label` (what is being started). */
  params?: Record<string, string | number>
  state: "active" | "done" | "failed"
}

export type PreviewFailureCode =
  | "install-failed"
  | "crashed"
  | "not-ready"
  | "start-failed"
  | "bad-recipe"
  | "no-free-port"
  | "ai-unavailable"
  | "ai-failed"
  | "python-deps"

export type PreviewNothingReason = "library" | "cli" | "empty" | "compose" | "unknown"

export type PreviewRecipeSource = "recipe" | "launch" | "stack" | "ai"

export interface PreviewRunnerStatus {
  projectId: string
  phase: PreviewRunnerPhase
  steps: PreviewStepInfo[]
  /** The port the preview shows (set from `starting` on). */
  port: number | null
  /** `/preview/<port>/`: the path on the server's preview proxy (phone and PWA); null until running. */
  previewPath: string | null
  /** `http://localhost:<port>/`: the preview's own address of the page. */
  url: string | null
  /** What is started (display text of the command), null before detection. */
  command: string | null
  source: PreviewRecipeSource | null
  startedAt: number | null
  readyAt: number | null
  /** `message` is the technical detail (English, from the runner); `recipeCode` says which rule a recipe broke. */
  failure: { code: PreviewFailureCode; message?: string; recipeCode?: string } | null
  nothing: { reason: PreviewNothingReason; message?: string } | null
  /** Why a stopped preview is stopped when it was not the owner: the server restarted, or nobody looked at it for hours. */
  stoppedReason: "restart" | "idle" | "evicted" | null
  /** Last lines of the log. */
  logTail: string[]
  /** The project may run its own code through the runner (the first press confirms it; until then the panel says so). */
  trusted: boolean
  /** Can «Попросить ИИ» run right now (a project without a running AI attempt). */
  aiAvailable: boolean
  /** The AI looked at this project (and wrote a recipe when it could). */
  aiTried: boolean
  /** The AI attempt is in flight. */
  aiRunning: boolean
  /** While running: the page is served from this folder, outside the project (or the chat's copy); null or absent when not. */
  outsideRoot?: string | null
}
