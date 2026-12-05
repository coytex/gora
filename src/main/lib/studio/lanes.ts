/**
 * Студия: concurrency lanes. A cloud job waits on the provider, so several run at once; a local job competes for the
 * machine's cores and memory with the models that share it, so the lanes are narrow: one heavy job (image generation) across
 * all engines, one light job (speech, speeches through a managed engine), one on the attached voice server (dictation keeps
 * its priority there) and one on the owner's Mac. The lanes are independent: a waiting heavy job never holds up a cloud one.
 */
import { STUDIO_LIMITS, type StudioModel, type StudioProviderId } from "../../../shared/studio"

export const STUDIO_LANES = ["cloud", "heavy", "light", "attach", "mac"] as const
export type StudioLane = (typeof STUDIO_LANES)[number]

export type LaneLimits = Record<StudioLane, number>

export const DEFAULT_LANE_LIMITS: LaneLimits = { cloud: STUDIO_LIMITS.concurrentJobs, heavy: 1, light: 1, attach: 1, mac: 1 }

/** Which lane a job runs in. A local-server model names its lane; an unknown local model is treated as heavy (the safe side). */
export function laneFor(provider: StudioProviderId, model: Pick<StudioModel, "local"> | null): StudioLane {
  if (provider === "local-mac") return "mac"
  if (provider === "local-server") return model?.local?.lane ?? "heavy"
  return "cloud"
}

/** Whether the lane of this provider depends on the model (and so is only known after the catalog answers). */
export const laneNeedsModel = (provider: StudioProviderId): boolean => provider === "local-server"

export interface StudioLanes {
  limit(lane: StudioLane): number
  busy(lane: StudioLane): number
  /** Takes a place in the lane and returns the function that gives it back, or null when the lane is full. */
  tryEnter(lane: StudioLane): (() => void) | null
}

export function createStudioLanes(limits: Partial<LaneLimits> = {}): StudioLanes {
  const max: LaneLimits = { ...DEFAULT_LANE_LIMITS, ...limits }
  const used: Record<StudioLane, number> = { cloud: 0, heavy: 0, light: 0, attach: 0, mac: 0 }
  return {
    limit: (lane) => max[lane],
    busy: (lane) => used[lane],
    tryEnter(lane) {
      if (used[lane] >= max[lane]) return null
      used[lane] += 1
      let left = false
      return () => {
        if (left) return
        left = true
        used[lane] -= 1
      }
    },
  }
}
