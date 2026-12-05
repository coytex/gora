/** Composition root of the server installer: the process-wide engine with the real SSH transport. */
import { join } from "node:path"
import { DEFAULT_IMAGE_SOURCE, IMPORTED_IMAGE_REF, type ImageSource } from "../../../shared/server-installer"
import { getRuntime } from "../../runtime"
import { bundledAssets } from "./assets"
import { ServerInstallerEngine, type EngineConfig } from "./engine"
import { bundledImageSource } from "./image-source"
import { OpenSshTransport } from "./ssh-transport"

export { ServerInstallerEngine, InstallerError, planSteps } from "./engine"
export type { AuthInput, ConnectInputForOwner, EngineConfig, EngineDeps } from "./engine"
export { OpenSshTransport, classifySshError } from "./ssh-transport"
export { probeConnectedImage, downloadServerImage, checkImageFile, envImageCandidates, bundledImageSource } from "./image-source"
export { discoverHosts, checkReachable, sendWakeOnLan, detectLocalTailscale } from "./lan"

/**
 * Build-time / environment configuration. The public image registry does not exist yet, so the image source is read
 * from the environment: GORA_SERVER_IMAGE (registry reference, optional @sha256 digest),
 * GORA_SERVER_IMAGE_TAR (a `docker save` file on this computer, for tests and offline use) and
 * GORA_ENROLL_PUBKEY (the public half of the phone enrollment key). With none of them set, the image bundled into the
 * build (resources/server-image/gora-server.tar.gz) is used, so a build works with zero setup.
 */
export function readInstallerConfig(env: NodeJS.ProcessEnv = process.env, resourcesDir: string | undefined = (process as { resourcesPath?: string }).resourcesPath): EngineConfig {
  const ref = env.GORA_SERVER_IMAGE?.trim()
  const tarPath = env.GORA_SERVER_IMAGE_TAR?.trim()
  let image: ImageSource = DEFAULT_IMAGE_SOURCE
  if (ref && tarPath) image = { kind: "local-tar", ref, tarPath, sha256: env.GORA_SERVER_IMAGE_SHA256?.trim() || undefined }
  else if (ref) {
    const at = ref.indexOf("@")
    image = at > 0 ? { kind: "registry", ref, digest: ref.slice(at + 1) } : { kind: "registry", ref }
  }
  else if (tarPath) image = { kind: "local-tar", ref: IMPORTED_IMAGE_REF, tarPath, sha256: env.GORA_SERVER_IMAGE_SHA256?.trim() || undefined }
  else image = bundledImageSource(resourcesDir) ?? image
  return { image, enrollPublicKey: env.GORA_ENROLL_PUBKEY?.trim() || null }
}

let engine: ServerInstallerEngine | null = null

export function getServerInstaller(): ServerInstallerEngine {
  if (!engine) {
    const runtime = getRuntime()
    const dataDir = join(runtime.host.paths.userData, "server-installer")
    engine = new ServerInstallerEngine({
      transport: new OpenSshTransport({ tmpDir: join(dataDir, "tmp"), home: runtime.host.paths.home }),
      dataDir,
      assets: bundledAssets(),
      config: readInstallerConfig(),
      deviceLabel: "Gora desktop",
      log: (message) => console.log(message),
    })
  }
  return engine
}
