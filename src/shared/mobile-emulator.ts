/**
 * «Эмулятор телефона»: the one-click install of the Android emulator pieces on a Gora server (Settings → ИИ → Эмулятор телефона).
 * Shared between the server (src/main/lib/mobile-preview/installer.ts), the tRPC router and the settings page.
 */

/** Where the owner reads the Android SDK terms (the full text is fetched from Google's repository and shown before install). */
export const ANDROID_LICENSE_URL = "https://developer.android.com/studio/terms"
/** Settings route of the section (deep link target). */
export const PHONE_EMULATOR_SETTINGS_ROUTE = { group: "ai", section: "phone-emulator" } as const
/** The command that adds the iOS runtime on the Mac. */
export const IOS_RUNTIME_COMMAND = "xcodebuild -downloadPlatform iOS"

export type EmulatorComponent = "platformTools" | "emulator" | "systemImage" | "image"

export type EmulatorJobPhase = "idle" | "manifest" | "downloading" | "extracting" | "building" | "removing" | "done" | "failed" | "cancelled"

export type EmulatorErrorCode =
  | "LICENSE_REQUIRED"
  | "NO_DOCKER"
  | "NOT_ROOTLESS"
  | "NO_SPACE"
  | "BUSY"
  | "IN_USE"
  | "OFFLINE"
  | "MANIFEST"
  | "CHECKSUM"
  | "DOWNLOAD"
  | "EXTRACT"
  | "BUILD"
  | "FAILED"

export interface EmulatorJob {
  phase: EmulatorJobPhase
  /** What is being worked on now (null while idle). */
  component: EmulatorComponent | null
  /** Step number (1-based) and how many steps this run has. */
  step: number
  steps: number
  /** Bytes of the current download and its size (0 when not downloading). */
  bytes: number
  total: number
  bytesPerSec: number
  error: { code: EmulatorErrorCode; message: string } | null
  startedAt: number | null
}

export type KvmState = "ok" | "denied" | "unknown"

export interface EmulatorStatus {
  /** The agent Docker is set up on this server (without it there is no emulator at all). */
  available: boolean
  /** The agent Docker is a rootless daemon (the emulator refuses a root one). null = could not tell. */
  rootless: boolean | null
  /** The `GORA_MOBILE_ALLOW_ROOT_DAEMON=1` override is set: a root Docker daemon is accepted (shown as a warning). */
  rootDaemonAllowed: boolean
  kvm: KvmState
  /** The OS user the Gora server (and its rootless Docker) runs as: the KVM command names it. */
  serviceUser: string
  image: { name: string; present: boolean; sizeBytes: number | null }
  sdk: {
    /** managed: the Gora profile; external: GORA_MOBILE_SDK_DIR or an older toolchain folder; none: nothing yet. */
    source: "managed" | "external" | "none"
    emulator: boolean
    platformTools: boolean
    systemImage: boolean
  }
  /** Everything a start needs is on this server. */
  installed: boolean
  versions: Partial<Record<Exclude<EmulatorComponent, "image">, string>>
  devicesRunning: number
  diskUsedBytes: number
  diskFreeBytes: number | null
  /** Bytes still to download for an install (0 when installed). */
  downloadBytes: number | null
  license: { url: string; accepted: boolean }
  job: EmulatorJob
}

export interface EmulatorLicense {
  id: string
  url: string
  text: string
  /** Hash of the text: an accepted licence is remembered only for this exact text. */
  hash: string
  accepted: boolean
}

export interface EmulatorUpdateInfo {
  latest: Partial<Record<Exclude<EmulatorComponent, "image">, string>>
  updateAvailable: boolean
}

export const EMULATOR_IDLE_JOB: EmulatorJob = { phase: "idle", component: null, step: 0, steps: 0, bytes: 0, total: 0, bytesPerSec: 0, error: null, startedAt: null }

/** English model/log-facing hints per error; the settings page shows the owner a translated line (`mobileEmulator.errors.<code>`). */
export const EMULATOR_ERROR_HINTS: Record<EmulatorErrorCode, string> = {
  LICENSE_REQUIRED: "The Android SDK licence must be accepted by the owner in Settings before the emulator is installed.",
  NO_DOCKER: "The agent Docker is not set up on this server, so there is no place to run the emulator.",
  NOT_ROOTLESS: "The agent Docker is not a rootless daemon; the emulator is not installed into it.",
  NO_SPACE: "Not enough free disk space for the emulator.",
  BUSY: "An emulator install or removal is already running.",
  IN_USE: "Phone emulators are running; stop them before removing or updating.",
  OFFLINE: "Google's download server could not be reached.",
  MANIFEST: "Google's package list did not contain the emulator pieces this server needs.",
  CHECKSUM: "A downloaded file did not match its checksum and was discarded.",
  DOWNLOAD: "The download failed.",
  EXTRACT: "A downloaded archive could not be unpacked.",
  BUILD: "The emulator image could not be built in the agent Docker.",
  FAILED: "The emulator install failed.",
}

/** The hint an agent (and the Phone panel) gets when no emulator is installed. */
export const NOT_INSTALLED_HINT = "The phone emulator is not installed on this server. The owner installs it in Settings → AI → Phone emulator with one click (it asks to accept the Android SDK licence); then call mobile_preview_start again."
