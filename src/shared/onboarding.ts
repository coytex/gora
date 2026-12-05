/**
 * First-run onboarding: the state, its pure rules and the interface tour (design 2026-12-03, stage 1).
 *
 * The state lives in `onboarding.json` in this Mac's userData (src/main/onboarding-state.ts); it holds no secrets.
 * Everything that decides whether the wizard or the tour is shown is here, with no file system and no DOM, so
 * the main process, the renderer and the tests share one rule.
 */

/** Screens in order: name (1), audience (2), where (3), server hand-off (4, the installer), local check, AI (5), tour offer (6). */
export const WIZARD_STEPS = ["name", "mode", "where", "server", "check", "ai", "tour"] as const
export type WizardStep = (typeof WIZARD_STEPS)[number]
export type Audience = "solo" | "team"
/** Where processes run: this computer, a rented server, an own machine in the network, a Gora server that already exists. */
export type Placement = "local" | "rent" | "own" | "existing"
export type TourStatus = "pending" | "running" | "done" | "skipped"
export type OnboardingReason = "fresh" | "existing-install" | "rerun" | "completed"

export interface OnboardingState {
  version: 1
  /** "pending" shows the wizard (from `step`); "done" never does. */
  wizard: "pending" | "done"
  step: WizardStep
  audience: Audience | null
  placement: Placement | null
  /** Consent to anonymous install statistics; off by default. Nothing is sent from this branch. */
  stats: boolean
  tour: { status: TourStatus; index: number }
  completedAt: number | null
  reason: OnboardingReason
}

export const NAME_MAX = 60

export function defaultOnboardingState(reason: OnboardingReason = "fresh"): OnboardingState {
  return { version: 1, wizard: "pending", step: "name", audience: null, placement: null, stats: false, tour: { status: "pending", index: 0 }, completedAt: null, reason }
}

/** The state of an installation that was set up before the wizard existed: it must never see it. */
export function doneOnboardingState(reason: OnboardingReason, now: number): OnboardingState {
  return { ...defaultOnboardingState(reason), wizard: "done", step: "tour", tour: { status: "skipped", index: 0 }, completedAt: now }
}

const isStep = (value: unknown): value is WizardStep => typeof value === "string" && (WIZARD_STEPS as readonly string[]).includes(value)
const isTourStatus = (value: unknown): value is TourStatus => value === "pending" || value === "running" || value === "done" || value === "skipped"
const isReason = (value: unknown): value is OnboardingReason => value === "fresh" || value === "existing-install" || value === "rerun" || value === "completed"

/** A stored value back into a state; anything unreadable is null (the caller decides what that means). */
export function parseOnboardingState(value: unknown): OnboardingState | null {
  if (!value || typeof value !== "object") return null
  const v = value as Record<string, unknown>
  if (v.version !== 1 || (v.wizard !== "pending" && v.wizard !== "done") || !isStep(v.step)) return null
  const tour = (v.tour && typeof v.tour === "object" ? v.tour : {}) as Record<string, unknown>
  const index = typeof tour.index === "number" && Number.isInteger(tour.index) && tour.index >= 0 && tour.index < 100 ? tour.index : 0
  return {
    version: 1,
    wizard: v.wizard,
    step: v.step,
    audience: v.audience === "solo" || v.audience === "team" ? v.audience : null,
    placement: v.placement === "local" || v.placement === "rent" || v.placement === "own" || v.placement === "existing" ? v.placement : null,
    stats: v.stats === true,
    tour: { status: isTourStatus(tour.status) ? tour.status : "pending", index },
    completedAt: typeof v.completedAt === "number" ? v.completedAt : null,
    reason: isReason(v.reason) ? v.reason : "fresh",
  }
}

export interface InitialOnboardingInputs {
  /** The stored state, if the file exists and is readable. */
  stored: OnboardingState | null
  /** profile.json existed before this launch (the app ran here before). */
  profileExisted: boolean
  /** runtime-target.json names a server: the Mac is already connected. */
  serverConfigured: boolean
  demo: boolean
  now: number
}

/**
 * The state at startup. A stored state wins. Without one, only a brand-new installation is "fresh": a profile
 * that already existed, a configured server or demo mode mean the owner set Gora up before the wizard, and an
 * update must not show it.
 */
export function decideInitialOnboarding(input: InitialOnboardingInputs): OnboardingState {
  if (input.stored) return input.stored
  if (input.demo) return doneOnboardingState("existing-install", input.now)
  if (input.profileExisted || input.serverConfigured) return doneOnboardingState("existing-install", input.now)
  return defaultOnboardingState("fresh")
}

export type RuntimeKind = "local" | "server"

/** The step to show now: after a server was connected (the app restarts into the server target) the wizard goes on with the AI screen. */
export function effectiveStep(state: OnboardingState, runtime: RuntimeKind): WizardStep {
  if (runtime === "server" && (state.step === "where" || state.step === "server" || state.step === "check")) return "ai"
  return state.step
}

/** The wizard owns the whole window for screens 1 to 4 and the local check. */
export function isEarlyStep(step: WizardStep): boolean {
  return step === "name" || step === "mode" || step === "where" || step === "server" || step === "check"
}

export function shouldShowWizard(state: OnboardingState | null): boolean {
  return !!state && state.wizard === "pending"
}

/** Screens with a progress dot (the server hand-off is one dot, shown only when it is on the path). */
export function visibleSteps(placement: Placement | null, runtime: RuntimeKind = "local"): WizardStep[] {
  const server = placement === "rent" || placement === "own" || placement === "existing"
  const steps: WizardStep[] = ["name", "mode"]
  if (runtime === "local") steps.push("where")
  if (server && runtime === "local") steps.push("server")
  if (placement === "local" && runtime === "local") steps.push("check")
  steps.push("ai", "tour")
  return steps
}

export function stepAfter(step: WizardStep, state: Pick<OnboardingState, "placement">, runtime: RuntimeKind = "local"): WizardStep {
  const steps = visibleSteps(state.placement, runtime)
  const at = steps.indexOf(step)
  if (at === -1) return "ai"
  return steps[Math.min(at + 1, steps.length - 1)]!
}

export function stepBefore(step: WizardStep, state: Pick<OnboardingState, "placement">, runtime: RuntimeKind = "local"): WizardStep | null {
  const steps = visibleSteps(state.placement, runtime)
  const at = steps.indexOf(step)
  return at > 0 ? steps[at - 1]! : null
}

export type NameCheck = { ok: true; name: string } | { ok: false; reason: "empty" | "too-long" }

export function checkName(raw: string): NameCheck {
  const name = raw.replace(/\s+/g, " ").trim()
  if (!name) return { ok: false, reason: "empty" }
  if (name.length > NAME_MAX) return { ok: false, reason: "too-long" }
  return { ok: true, name }
}

/** What the renderer may change; the main process applies it through `applyOnboardingPatch`. */
export interface OnboardingPatch {
  step?: WizardStep
  audience?: Audience | null
  placement?: Placement | null
  stats?: boolean
  tour?: Partial<OnboardingState["tour"]>
  wizard?: "pending" | "done"
}

/** A patch applied to a state; invalid fields are ignored, finishing the wizard stamps the time. */
export function applyOnboardingPatch(state: OnboardingState, patch: OnboardingPatch, now: number): OnboardingState {
  const next: OnboardingState = { ...state, tour: { ...state.tour } }
  if (patch.step !== undefined && isStep(patch.step)) next.step = patch.step
  if (patch.audience !== undefined && (patch.audience === null || patch.audience === "solo" || patch.audience === "team")) next.audience = patch.audience
  if (patch.placement !== undefined && (patch.placement === null || ["local", "rent", "own", "existing"].includes(patch.placement))) next.placement = patch.placement
  if (patch.stats !== undefined) next.stats = patch.stats === true
  if (patch.tour) {
    if (patch.tour.status !== undefined && isTourStatus(patch.tour.status)) next.tour.status = patch.tour.status
    if (patch.tour.index !== undefined && Number.isInteger(patch.tour.index) && patch.tour.index >= 0 && patch.tour.index < 100) next.tour.index = patch.tour.index
  }
  if (patch.wizard !== undefined && (patch.wizard === "pending" || patch.wizard === "done")) {
    next.wizard = patch.wizard
    if (patch.wizard === "done" && next.completedAt === null) { next.completedAt = now; if (next.reason === "fresh" || next.reason === "rerun") next.reason = "completed" }
    if (patch.wizard === "pending") next.completedAt = null
  }
  return next
}

/** «Пройти настройку заново»: the answers stay as the starting values, the wizard and the tour start over. */
export function restartedOnboardingState(state: OnboardingState): OnboardingState {
  return { ...state, wizard: "pending", step: "name", tour: { status: "pending", index: 0 }, completedAt: null, reason: "rerun" }
}

/** The tour alone again (Settings → О приложении → Обучение); the wizard stays done. */
export function restartedTour(state: OnboardingState): OnboardingState {
  return { ...state, tour: { status: "running", index: 0 } }
}

export interface TourStepDef {
  id: "hub" | "projects" | "tasks" | "input" | "files" | "settings"
  /** CSS selectors of the real element, tried in order; none found means the card is centered. */
  selectors: readonly string[]
}

export const TOUR_STEPS: readonly TourStepDef[] = [
  { id: "hub", selectors: ['.gora-sb-row[data-id="chat"]', '.gora-sb-row[data-id="today"]'] },
  { id: "projects", selectors: ['.gora-sb-row[data-id="projects"]', '.gora-sb-mode [data-mode="code"]', '.gora-sb-mini [data-mode="code"]'] },
  { id: "tasks", selectors: ['.gora-sb-row[data-id="board"]'] },
  { id: "input", selectors: ['[data-chat-input]', '[contenteditable="true"]'] },
  { id: "files", selectors: ['.gora-sb-row[data-id="files"]', '.gora-sb-row[data-id="diary"]'] },
  { id: "settings", selectors: ['.gora-sb-row[data-id="settings"]'] },
]

export type TourAction = "next" | "back" | "skip" | "finish"

/** The tour state after an action; the index is clamped, finishing at the last step marks it done. */
export function tourReduce(tour: OnboardingState["tour"], action: TourAction, total: number = TOUR_STEPS.length): OnboardingState["tour"] {
  if (tour.status !== "running") return tour
  switch (action) {
    case "skip": return { status: "skipped", index: tour.index }
    case "finish": return { status: "done", index: total - 1 }
    case "back": return { status: "running", index: Math.max(0, tour.index - 1) }
    case "next": return tour.index >= total - 1 ? { status: "done", index: total - 1 } : { status: "running", index: tour.index + 1 }
  }
}

export function shouldShowTour(state: OnboardingState | null): boolean {
  return !!state && state.wizard === "done" && state.tour.status === "running"
}

/** The tour offer (screen 6) is a card over the real interface. */
export function shouldShowTourOffer(state: OnboardingState | null): boolean {
  return !!state && state.wizard === "pending" && state.step === "tour"
}

export type LocalCheckId = "disk" | "git" | "tools"
export type LocalCheckStatus = "ok" | "warn" | "fail"
export interface LocalCheckItem { id: LocalCheckId; status: LocalCheckStatus; /** Free GB for the disk, a version string for the tools. */ detail: string | null }
export interface LocalCheckResult { items: LocalCheckItem[]; /** The worst status of the items. */ status: LocalCheckStatus }

export const DISK_WARN_GB = 5
export const DISK_FAIL_GB = 1

export function worstStatus(items: readonly LocalCheckItem[]): LocalCheckStatus {
  return items.some(item => item.status === "fail") ? "fail" : items.some(item => item.status === "warn") ? "warn" : "ok"
}

export function diskStatus(freeBytes: number | null): LocalCheckItem {
  if (freeBytes === null || !Number.isFinite(freeBytes)) return { id: "disk", status: "warn", detail: null }
  const gb = freeBytes / 1024 ** 3
  const detail = gb >= 10 ? String(Math.round(gb)) : gb.toFixed(1)
  return { id: "disk", status: gb < DISK_FAIL_GB ? "fail" : gb < DISK_WARN_GB ? "warn" : "ok", detail }
}
