import type { Placement, RuntimeKind, WizardStep } from "../../../shared/onboarding"

/**
 * The named step bar of the wizard: «Шаг N из 5 · Название». The number of steps depends on where Gora will work, so
 * the bar is shown for a path: the server path has five steps, working on this computer three, joining a server three.
 * (Kept apart from the wizard so the app can use it without loading the wizard.)
 */
export type PathId = "main" | "local" | "join"
export type StepNameKey = "know" | "place" | "server" | "install" | "done" | "connect" | "check"

export const PATH_STEPS: Record<PathId, readonly StepNameKey[]> = {
  main: ["know", "place", "server", "install", "done"],
  local: ["know", "place", "done"],
  join: ["know", "connect", "done"],
}

export function pathOfPlacement(placement: Placement | null): PathId {
  if (placement === "local") return "local"
  if (placement === "existing") return "join"
  return "main"
}

/** The index of a step among the segments of its path (the installer's own screens set theirs: server 2, install 3, done 4). */
export function dotIndex(step: WizardStep, placement: Placement | null, runtime: RuntimeKind): { index: number; total: number; path: PathId } {
  const path = pathOfPlacement(runtime === "server" && placement === "local" ? null : placement)
  const total = PATH_STEPS[path].length
  const last = total - 1
  switch (step) {
    case "name":
    case "mode":
      return { index: 0, total, path }
    case "where":
      return { index: 1, total, path }
    case "server":
      return { index: path === "join" ? 1 : 2, total, path }
    case "check":
      return { index: path === "local" ? 2 : 1, total, path }
    case "ai":
    case "tour":
      return { index: last, total, path }
  }
}
