import { getRuntime } from "../../runtime"
import { getAssetStore } from "../assets/service"
import { createArtifacts, type Artifacts } from "./store"

export * from "./store"

let instance: Artifacts | null = null

/** The artifact store wired to the running process (asset store, profile). */
export function getArtifacts(): Artifacts {
  instance ??= createArtifacts({ store: getAssetStore, profileRoot: () => getRuntime().host.paths.profileRoot })
  return instance
}
