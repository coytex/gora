/**
 * The Mac target: announced, not built. It reports «скоро» and refuses every
 * action, so the target switch and the service already cover two targets.
 * The desktop will implement the same interface (see local-models/types.ts).
 */
import { tm } from "../i18n"
import { LocalModelError, type LocalModelTarget, type TargetAvailability, type TargetResources } from "./types"

export class MacTarget implements LocalModelTarget {
  readonly id = "mac" as const

  async available(): Promise<TargetAvailability> {
    return { available: false, comingSoon: true, reason: tm("localModels.comingSoon") }
  }

  #refuse(): never {
    throw new LocalModelError("coming-soon", tm("localModels.comingSoon"))
  }

  preflight(): Promise<void> { return this.#refuse() }
  allocatePort(): Promise<number> { return this.#refuse() }
  baseUrlFor(): string { return this.#refuse() }
  install(): Promise<never> { return this.#refuse() }
  start(): Promise<void> { return this.#refuse() }
  stop(): Promise<void> { return this.#refuse() }
  recreate(): Promise<never> { return this.#refuse() }
  remove(): Promise<void> { return this.#refuse() }
  checkTools(): Promise<never> { return this.#refuse() }
  async list(): Promise<[]> { return [] }
  resources(): Promise<TargetResources> { return this.#refuse() }
}
