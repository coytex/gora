export type VaultState =
  | { state: "unknown" }
  | {
      state: "locked" | "unlocked"
      privateVolume: {
        mounted: boolean
        pendingWrites: number
        openHandles: number
      }
    }

export interface VaultGate {
  state(): VaultState
}

/** Broad access stays blocked until the real vault service is available. */
export class DefaultVaultGate implements VaultGate {
  state(): VaultState {
    return { state: "unknown" }
  }
}

/** Missing or malformed runtime data must never permit broad access. */
export function isVaultQuiescent(state: VaultState): boolean {
  try {
    if (
      typeof state !== "object" ||
      state === null ||
      Array.isArray(state) ||
      state.state !== "locked"
    ) {
      return false
    }
    const volume = state.privateVolume
    return (
      typeof volume === "object" &&
      volume !== null &&
      !Array.isArray(volume) &&
      volume.mounted === false &&
      volume.pendingWrites === 0 &&
      volume.openHandles === 0
    )
  } catch {
    return false
  }
}
