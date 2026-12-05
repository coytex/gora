/**
 * «Телефон» in the Preview dock: shapes shared by the server, the agent tools and the panel.
 * One Android emulator per project runs in the agent Docker (src/main/lib/mobile-preview/), its screen is streamed to the
 * panel through the server preview proxy, and the same device is driven by the agent tools mobile_*.
 */
import { NOT_INSTALLED_HINT } from "./mobile-emulator"

export interface MobileProfile {
  width: number
  height: number
  dpi: number
}

/** Device sizes the owner can pick; the emulator's pixels (the panel scales them). */
export const MOBILE_PROFILES = {
  phone: { width: 720, height: 1440, dpi: 320 },
  "phone-small": { width: 640, height: 1136, dpi: 320 },
  "phone-large": { width: 824, height: 1832, dpi: 320 },
  tablet: { width: 1200, height: 1920, dpi: 240 },
} as const satisfies Record<string, MobileProfile>

export type MobileProfileId = keyof typeof MOBILE_PROFILES
export const MOBILE_PROFILE_IDS = Object.keys(MOBILE_PROFILES) as MobileProfileId[]
export const isMobileProfileId = (value: unknown): value is MobileProfileId => typeof value === "string" && value in MOBILE_PROFILES

/** Hardware keys: the name the panel and the agents use, and the Android key code it sends. */
export const MOBILE_KEYS = {
  home: "KEYCODE_HOME",
  back: "KEYCODE_BACK",
  recents: "KEYCODE_APP_SWITCH",
  enter: "KEYCODE_ENTER",
  delete: "KEYCODE_DEL",
  tab: "KEYCODE_TAB",
  menu: "KEYCODE_MENU",
  volume_up: "KEYCODE_VOLUME_UP",
  volume_down: "KEYCODE_VOLUME_DOWN",
  power: "KEYCODE_POWER",
} as const
export type MobileKey = keyof typeof MOBILE_KEYS
export const MOBILE_KEY_NAMES = Object.keys(MOBILE_KEYS) as [MobileKey, ...MobileKey[]]

export type MobilePhase = "off" | "queued" | "starting" | "booting" | "ready" | "failed"

export type MobileErrorCode =
  | "NO_DOCKER"
  | "NO_KVM"
  | "NOT_INSTALLED"
  | "DEVICE_CAP"
  | "NO_RAM"
  | "QUEUED"
  | "BOOT_FAILED"
  | "NOT_RUNNING"
  | "NOT_READY"
  | "BAD_INPUT"
  | "APK_INVALID"
  | "APK_NOT_FOUND"
  | "ADB_FAILED"
  | "FAILED"

/** What an agent is told about each failure (English, model-facing) and the i18n key the panel shows the owner. */
export const MOBILE_ERROR_HINTS: Record<MobileErrorCode, string> = {
  NO_DOCKER: "The agent Docker is not configured on this server, so there is no phone emulator.",
  NO_KVM: "The server's /dev/kvm is not usable by the agent Docker (a host setting the owner must allow), so the emulator cannot start.",
  NOT_INSTALLED: NOT_INSTALLED_HINT,
  DEVICE_CAP: "All phone emulators the server allows are in use by other projects; stop one or try later.",
  NO_RAM: "The server does not have enough free memory for another emulator now.",
  QUEUED: "The server is busy with other heavy jobs; the emulator waits in the heavy-job queue. Call mobile_preview_start again to keep your place.",
  BOOT_FAILED: "The emulator did not finish starting.",
  NOT_RUNNING: "This project's phone emulator is not running. Call mobile_preview_start first.",
  NOT_READY: "The emulator is still starting. Wait a little and try again.",
  BAD_INPUT: "The arguments were not accepted.",
  APK_INVALID: "That file is not a usable APK (it must be a .apk file inside this project, up to 200 MB).",
  APK_NOT_FOUND: "No APK was found in this project. Build a debug APK first (for example gradlew assembleDebug).",
  ADB_FAILED: "The emulator did not accept the command.",
  FAILED: "The phone emulator failed.",
}

export interface MobileDeviceStatus {
  phase: MobilePhase
  profile: MobileProfileId
  /** Landscape. */
  rotated: boolean
  /** The published port on the agent Docker address (the panel opens it through the server preview proxy); null when off. */
  port: number | null
  error: { code: MobileErrorCode; message: string } | null
  /** The app the last install put on the device (third-party package id). */
  packageId: string | null
  /** Heavy-job queue position while phase is queued. */
  queuePosition: number | null
  /** Minutes until the device is stopped: the sooner of the idle stop and the lifetime cap. */
  idleMinutes: number | null
  /** The secret the screen stream needs (the noVNC page and its WebSocket); only the project's own status call hands it out. */
  streamToken: string | null
  /** Seconds since the device was started. */
  uptimeSeconds: number | null
  /** The device was stopped on its own (idle, or the lifetime cap) and this is why; cleared by the next start. */
  stoppedBecause: "idle" | "lifetime" | null
  /** What the server can do: false when KVM or the image is missing and no start will work. */
  limits: { maxDevices: number; running: number }
}

export const MOBILE_IDLE_DEFAULT_MINUTES = 15
/** A device never lives longer than this, even when somebody keeps watching it. */
export const MOBILE_MAX_LIFETIME_MINUTES = 180
/** Error codes that need a one-time owner step on the server: retrying cannot help. NOT_INSTALLED is not one of them: the owner installs the emulator in Settings with one click. */
export const MOBILE_SETUP_CODES: readonly MobileErrorCode[] = ["NO_DOCKER", "NO_KVM"]
export const MOBILE_MAX_DEVICES_DEFAULT = 2
export const MOBILE_MEMORY_BYTES = 6 * 1024 ** 3
export const MOBILE_APK_MAX_BYTES = 200 * 1024 ** 2
export const MOBILE_LOGCAT_MAX_LINES = 300
