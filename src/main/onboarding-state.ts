/**
 * The onboarding state file (`onboarding.json` in userData): where the first-run wizard and the tour are.
 * Written atomically, holds no secrets. The rules are in src/shared/onboarding.ts; this is only the file and
 * the startup wiring (whether this is a brand-new installation).
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import {
  applyOnboardingPatch,
  decideInitialOnboarding,
  parseOnboardingState,
  restartedOnboardingState,
  restartedTour,
  type OnboardingPatch,
  type OnboardingState,
} from "../shared/onboarding"

export const ONBOARDING_FILE = "onboarding.json"

export interface OnboardingStoreOptions {
  /** Directory of `onboarding.json` (userData). */
  dir: string
  profileExisted: boolean
  serverConfigured: boolean
  demo?: boolean
  now?: () => number
  log?: (message: string) => void
}

export class OnboardingStore {
  readonly file: string
  private state: OnboardingState
  private readonly now: () => number
  private readonly log: (message: string) => void

  constructor(options: OnboardingStoreOptions) {
    this.file = join(options.dir, ONBOARDING_FILE)
    this.now = options.now ?? Date.now
    this.log = options.log ?? ((message) => console.warn(message))
    const stored = this.read()
    this.state = decideInitialOnboarding({ stored, profileExisted: options.profileExisted, serverConfigured: options.serverConfigured, demo: !!options.demo, now: this.now() })
    // Written at once: a fresh installation that quits before answering stays "fresh" (not an existing install) on the next launch.
    if (!stored) this.write()
  }

  private read(): OnboardingState | null {
    if (!existsSync(this.file)) return null
    try {
      const parsed = parseOnboardingState(JSON.parse(readFileSync(this.file, "utf8")))
      if (parsed) return parsed
      this.log(`[onboarding] ${this.file} is malformed; deciding from the installation`)
    } catch (error) {
      this.log(`[onboarding] ${this.file} could not be read (${error instanceof Error ? error.message : String(error)}); deciding from the installation`)
    }
    return null
  }

  private write(): void {
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      const tmp = `${this.file}.tmp`
      writeFileSync(tmp, JSON.stringify(this.state, null, 2), "utf8")
      renameSync(tmp, this.file)
    } catch (error) {
      this.log(`[onboarding] could not save ${this.file}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  get(): OnboardingState {
    return this.state
  }

  update(patch: OnboardingPatch): OnboardingState {
    this.state = applyOnboardingPatch(this.state, patch, this.now())
    this.write()
    return this.state
  }

  /** «Пройти настройку заново». */
  restartWizard(): OnboardingState {
    this.state = restartedOnboardingState(this.state)
    this.write()
    return this.state
  }

  /** «Показать обучение снова». */
  restartTour(): OnboardingState {
    this.state = restartedTour(this.state)
    this.write()
    return this.state
  }
}

let instance: OnboardingStore | null = null

export function initOnboardingStore(options: OnboardingStoreOptions): OnboardingStore {
  if (!instance) instance = new OnboardingStore(options)
  return instance
}

export function getOnboardingStore(): OnboardingStore | null {
  return instance
}

/** True when `runtime-target.json` in `dataDir` names a server (the Mac is connected to one). */
export function hasServerTargetFile(dataDir: string): boolean {
  try {
    const file = join(dataDir, "runtime-target.json")
    if (!existsSync(file)) return false
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { kind?: unknown }
    return parsed?.kind === "server"
  } catch {
    return false
  }
}
