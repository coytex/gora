import { z } from 'zod'

/**
 * `ios.simulator`: what a server-side agent (or the owner's own panel, locally) may do to the iOS Simulator on a paired Mac.
 *
 * ONE operation, `ios.exec`, whose args are a discriminated union on `action`, like `preview.exec`. Nothing here is a shell:
 * every action is a typed simctl/idb call built on the Mac from validated fields, never a command line from the model.
 * The wire version of the executor protocol stays 1; support is announced in `executor.mode` as `iosProtocol`, and only to a server that
 * announced `ios-mode` in `executor.capabilities` (an older server rejects unknown keys of the mode message).
 * Unlike `ui.preview` the scope is never issued without the owner's approval card.
 */
export const EXECUTOR_IOS_PROTOCOL = 1 as const
/** What a Mac adds to `executor.mode` for iOS: only on macOS, and only to a server that announced `ios-mode` (see wire.ts). */
export function iosModeFields(platform: string, serverCapabilities: readonly string[]): { iosProtocol?: typeof EXECUTOR_IOS_PROTOCOL } {
  return platform === 'darwin' && serverCapabilities.includes('ios-mode') ? { iosProtocol: EXECUTOR_IOS_PROTOCOL } : {}
}
export const IOS_UPLOAD_PIECE_BYTES = 4 * 1024 * 1024
export const IOS_BUILD_MAX_BYTES = 300 * 1024 ** 2
export const IOS_LOG_MAX_LINES = 300
export const IOS_LOG_MAX_SECONDS = 30
export const IOS_FRAME_MIN_INTERVAL_MS = 250
export const IOS_FRAME_MAX_FPS = 4

export const IOS_ERROR_CODES = [
  /** No Mac with Gora open is connected to this server (or the app runs off macOS). */
  'NO_MAC',
  /** The Mac has no Xcode / command line tools with simctl. */
  'NO_XCODE',
  /** Xcode is there but no iOS runtime is installed (Settings → ИИ → Эмулятор телефона → iPhone downloads it). */
  'NO_RUNTIME',
  /** The owner has not allowed the «iOS-симулятор» scope for this run. */
  'NOT_GRANTED',
  /** The Mac runs a Gora that does not know ios.exec. */
  'IOS_UNSUPPORTED',
  'NO_DEVICE',
  'NOT_BOOTED',
  'BAD_INPUT',
  'BUILD_INVALID',
  'BUILD_NOT_FOUND',
  'NO_INPUT_PATH',
  'UNSUPPORTED_ACTION',
  'SIMCTL_FAILED',
  'IOS_TIMEOUT',
  'IOS_FAILED',
  'IOS_NO_PROJECT',
] as const
export type IosErrorCode = (typeof IOS_ERROR_CODES)[number]
export function isIosErrorCode(value: unknown): value is IosErrorCode {
  return typeof value === 'string' && (IOS_ERROR_CODES as readonly string[]).includes(value)
}

/** Hardware keys the simulator can take: `home` goes through simctl (springboard), the rest need idb or the Simulator window. */
export const IOS_KEYS = ['home', 'lock', 'volume_up', 'volume_down', 'siri', 'enter', 'delete', 'tab', 'escape'] as const
export type IosKey = (typeof IOS_KEYS)[number]

export const iosUdidSchema = z.string().regex(/^[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}$/)
const udid = iosUdidSchema
const coord = z.number().finite().min(0).max(5000)
/** The first character is alphanumeric, so a bundle id can never look like an option of simctl. */
export const bundleIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]*(?:\.[A-Za-z0-9-]+)+$/).max(200)
const buildName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}\.zip$/)
const baseUrl = z.string().min(3).max(2000)

export const iosExecArgsSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('status') }).strict(),
  z.object({ action: z.literal('list') }).strict(),
  z.object({ action: z.literal('boot'), udid }).strict(),
  z.object({ action: z.literal('shutdown'), udid }).strict(),
  // A built .app (zipped, e.g. `ditto -c -k --keepParent X.app X.zip`) travels in pieces into Gora's own inbox on the Mac.
  z.object({ action: z.literal('upload'), name: buildName, offset: z.number().int().min(0).max(IOS_BUILD_MAX_BYTES), content: z.string().max(Math.ceil(IOS_UPLOAD_PIECE_BYTES * 4 / 3) + 8), done: z.boolean().optional() }).strict(),
  z.object({ action: z.literal('install'), udid, name: buildName, launch: z.boolean().optional() }).strict(),
  z.object({ action: z.literal('launch'), udid, bundleId: bundleIdSchema }).strict(),
  z.object({ action: z.literal('openUrl'), udid, url: baseUrl }).strict(),
  z.object({ action: z.literal('screenshot'), udid }).strict(),
  z.object({ action: z.literal('frame'), udid, ifNot: z.string().max(64).optional() }).strict(),
  z.object({ action: z.literal('tap'), udid, x: coord, y: coord }).strict(),
  z.object({ action: z.literal('swipe'), udid, fromX: coord, fromY: coord, toX: coord, toY: coord, durationMs: z.number().int().min(50).max(3000).optional() }).strict(),
  z.object({ action: z.literal('text'), udid, text: z.string().min(1).max(1000) }).strict(),
  z.object({ action: z.literal('key'), udid, key: z.enum(IOS_KEYS) }).strict(),
  z.object({ action: z.literal('rotate'), udid, direction: z.enum(['left', 'right']) }).strict(),
  z.object({ action: z.literal('logs'), udid, seconds: z.number().int().min(1).max(IOS_LOG_MAX_SECONDS).optional(), lines: z.number().int().min(1).max(IOS_LOG_MAX_LINES).optional(), filter: z.string().max(100).optional(), bundleId: bundleIdSchema.optional(), mode: z.enum(['recent', 'stream']).optional() }).strict(),
])
export type IosExecArgs = z.infer<typeof iosExecArgsSchema>
export type IosAction = IosExecArgs['action']
export const IOS_ACTIONS = ['status', 'list', 'boot', 'shutdown', 'upload', 'install', 'launch', 'openUrl', 'screenshot', 'frame', 'tap', 'swipe', 'text', 'key', 'rotate', 'logs'] as const satisfies readonly IosAction[]

/** What the Mac answers. */
export type IosExecOutcome = { ok: true; data: Record<string, unknown> } | { ok: false; code: IosErrorCode; message?: string }

/** Which way input reaches the simulator, best first. `idb`: Facebook idb companion (exact); `cgevent`: mouse/keyboard events posted
 * to the Simulator window (approximate, needs Accessibility); `applescript`: System Events keystrokes only (no touch). */
export type IosInputPath = 'idb' | 'cgevent' | 'applescript' | 'none'

export interface IosRuntimeInfo { identifier: string; name: string; version: string; platform: string; available: boolean }
export interface IosDeviceInfo {
  udid: string; name: string; state: 'Booted' | 'Shutdown' | 'Booting' | 'ShuttingDown' | 'Creating' | 'Unknown'
  runtime: string; runtimeName: string; available: boolean; deviceTypeIdentifier?: string; isIphone: boolean
}
export interface IosToolStatus {
  protocol: number
  xcode: { ok: boolean; developerDir?: string; version?: string }
  simctl: boolean
  idb: boolean
  inputPath: IosInputPath
  runtimes: number
  /** Why nothing works, when it does not. */
  problem?: Extract<IosErrorCode, 'NO_XCODE' | 'NO_RUNTIME'>
}

/** Honest, actionable text (English, model-facing) for each code. */
export const IOS_ERROR_HINTS: Record<IosErrorCode, string> = {
  // i18n-ignore: text read by the model
  NO_MAC: "No Mac with Gora open is connected, and the iOS Simulator only runs on macOS. Ask the owner to open Gora on the Mac and turn on «Доступ ИИ к Mac»; meanwhile use platform \"android\" or the web preview in iPhone frames.",
  // i18n-ignore: text read by the model
  NO_XCODE: 'The Mac has no usable Xcode, so there is no simctl. Do not ask for manual downloads: tell the owner to open Gora on the Mac, Settings → ИИ → Эмулятор телефона → iPhone: it opens Xcode in the App Store, detects it and walks through selecting it.',
  // i18n-ignore: text read by the model
  NO_RUNTIME: 'Xcode is installed but has no iOS simulator runtime. Tell the owner to press «Скачать среду iOS» in Gora on the Mac, Settings → ИИ → Эмулятор телефона → iPhone; it downloads the runtime with progress and creates an iPhone simulator.',
  // i18n-ignore: text read by the model
  NOT_GRANTED: 'The owner has not allowed «iOS-симулятор» for this task. Ask for it with mac_request_access (scope ios.simulator) or tell the owner to press Allow on the Mac.',
  IOS_UNSUPPORTED: "The Gora on the owner's Mac is too old for the iOS Simulator. Ask the owner to update Gora on the Mac.",
  NO_DEVICE: 'No such simulator. Call mobile_preview_start with platform "ios" to list the available devices.',
  NOT_BOOTED: 'That simulator is not booted. Call mobile_preview_start with platform "ios" first.',
  BAD_INPUT: 'The arguments were not accepted.',
  BUILD_INVALID: 'That file is not a usable iOS build: give a built .app folder (for the Simulator, not a device build) or a .zip of it, inside this project, up to 300 MB.',
  BUILD_NOT_FOUND: 'No iOS Simulator build (.app) was found in this project. Build one first (xcodebuild -sdk iphonesimulator, or `npx expo run:ios`).',
  // i18n-ignore: text read by the model
  NO_INPUT_PATH: 'The Mac has neither idb nor Accessibility access for Gora, so taps and typing cannot reach the Simulator. Tell the owner to press «Установить idb» or open the Accessibility permission from Gora on the Mac, Settings → ИИ → Эмулятор телефона → iPhone.',
  UNSUPPORTED_ACTION: 'This simulator cannot do that with the input path available on the Mac.',
  SIMCTL_FAILED: 'The Simulator did not accept the command.',
  IOS_TIMEOUT: 'The Simulator did not answer in time.',
  IOS_FAILED: 'The iOS Simulator action failed.',
  IOS_NO_PROJECT: 'This chat has no project, so it has no iOS build to install. (Hub chats have none.)',
}

// ---------------------------------------------------------------------------------------------------------------------------------
// `ios.setup`: the owner's installer for everything the iPhone preview needs on this Mac (Settings → ИИ → Эмулятор телефона → iPhone).
// It is NOT part of `ios.exec` and is never reachable by an agent: the owner's click in Gora on the Mac is the approval, the actions are
// typed (a fixed program with fixed arguments; only a simulator name and two identifiers checked by regex are ever filled in) and nothing
// here is a shell. Gora never handles an administrator password: what needs `sudo` is shown as a command for the owner's Terminal.
// ---------------------------------------------------------------------------------------------------------------------------------
export const IOS_DEVICE_TYPE_RE = /^com\.apple\.CoreSimulator\.SimDeviceType\.[A-Za-z0-9][A-Za-z0-9-]{0,80}$/
export const IOS_RUNTIME_ID_RE = /^com\.apple\.CoreSimulator\.SimRuntime\.iOS-[0-9][0-9-]{0,20}$/
export const IOS_XCODE_APP_ID = 497799835
export const IOS_XCODE_STORE_URL = `macappstore://apps.apple.com/app/id${IOS_XCODE_APP_ID}`
export const IOS_ACCESSIBILITY_URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'
/** Homebrew's own installer line, shown to copy; Gora never runs it. */
export const IOS_BREW_INSTALL_COMMAND = '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"'
export const IOS_SELECT_XCODE_COMMAND = 'sudo xcode-select -s /Applications/Xcode.app/Contents/Developer && sudo xcodebuild -license accept && sudo xcodebuild -runFirstLaunch'
export const IOS_RUNTIME_DOWNLOAD_ESTIMATE_BYTES = 8 * 1024 ** 3
export const IOS_IDB_INSTALL_ESTIMATE_BYTES = 600 * 1024 ** 2
export const IOS_XCODE_DOWNLOAD_ESTIMATE_BYTES = 3 * 1024 ** 3
export const IOS_XCODE_INSTALLED_ESTIMATE_BYTES = 12 * 1024 ** 3
export const IOS_SETUP_LOG_LINES = 60

const simName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 ._()-]{0,40}$/)
export const iosSetupArgsSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('probe') }).strict(),
  z.object({ action: z.literal('openXcodeStore') }).strict(),
  z.object({ action: z.literal('openAccessibility') }).strict(),
  z.object({ action: z.literal('startRuntimeDownload') }).strict(),
  z.object({ action: z.literal('startIdbInstall') }).strict(),
  z.object({ action: z.literal('cancelJob') }).strict(),
  z.object({ action: z.literal('createDevice'), deviceType: z.string().regex(IOS_DEVICE_TYPE_RE), runtime: z.string().regex(IOS_RUNTIME_ID_RE), name: simName.optional() }).strict(),
])
export type IosSetupArgs = z.infer<typeof iosSetupArgsSchema>

export const IOS_SETUP_ERROR_CODES = ['NOT_MAC', 'NEEDS_XCODE', 'NEEDS_RUNTIME', 'NO_BREW', 'BUSY', 'NO_JOB', 'BAD_INPUT', 'NO_SUCH_TYPE', 'FAILED'] as const
export type IosSetupErrorCode = (typeof IOS_SETUP_ERROR_CODES)[number]
export type IosSetupOutcome = { ok: true; data: IosSetupState } | { ok: false; code: IosSetupErrorCode; message?: string; data?: IosSetupState }

export type IosSetupJobKind = 'runtime' | 'idb'
export interface IosSetupJob {
  kind: IosSetupJobKind | null
  phase: 'idle' | 'running' | 'done' | 'failed' | 'cancelled'
  /** 0..100 when the tool printed one, else null (indeterminate). */
  percent: number | null
  bytes: number | null
  total: number | null
  /** idb: which of the steps is running, 1-based; 0 for the single-step runtime job. */
  step: number
  steps: number
  stepLabel: string | null
  startedAt: number | null
  finishedAt: number | null
  error: string | null
  /** The last lines the tool printed (paths shortened, secrets taken out). */
  lines: string[]
}
export const IOS_IDLE_JOB: IosSetupJob = { kind: null, phase: 'idle', percent: null, bytes: null, total: null, step: 0, steps: 0, stepLabel: null, startedAt: null, finishedAt: null, error: null, lines: [] }

export interface IosDeviceTypeInfo { identifier: string; name: string }
export interface IosSetupState {
  xcode: {
    /** ok: Xcode selected and answering; select: Xcode.app is installed but the Command Line Tools (or nothing) are selected; license: selected but its licence or first launch is pending; missing: no Xcode.app. */
    state: 'ok' | 'select' | 'license' | 'missing'
    developerDir?: string
    version?: string
    appInstalled: boolean
  }
  runtimes: IosRuntimeInfo[]
  /** Bytes the installed iOS runtimes take (from `simctl runtime list`), null when unknown. */
  runtimeBytes: number | null
  deviceTypes: IosDeviceTypeInfo[]
  devices: IosDeviceInfo[]
  brew: { present: boolean }
  idb: { companion: boolean; client: boolean }
  /** AXIsProcessTrusted for Gora; null when it cannot be read. */
  accessibility: boolean | null
  freeBytes: number | null
  job: IosSetupJob
  commands: { selectXcode: string; brewInstall: string }
}
