/**
 * Where the server image comes from. The public registry does not exist yet (design stage 0), so the source is
 * configuration, never a constant in the engine:
 *  - `registry`: `docker pull <ref>` on the host, optionally pinned by digest;
 *  - `local-tar`: an image saved on the Mac (`docker save`) is streamed to the host and loaded (tests, air gaps);
 *  - `present`: the image is already on the host;
 *  - `connected-server`: the Gora server this desktop is connected to streams its own image (downloaded here first).
 */
export type ImageSource =
  | { kind: "registry"; ref: string; digest?: string }
  | { kind: "local-tar"; ref: string; tarPath: string; sha256?: string }
  | { kind: "present"; ref: string }
  | { kind: "connected-server"; ref: string }

/** Placeholder until the public registry exists; the installer refuses to run with it so nothing pulls a wrong image. */
export const UNSET_IMAGE_REF = "registry.invalid/gora/gora-server:unset"

export const DEFAULT_IMAGE_SOURCE: ImageSource = { kind: "registry", ref: UNSET_IMAGE_REF }

/** The server this desktop is already connected to can hand over its own image (`GET /installer/image`). */
export type ConnectedImageSource = Extract<ImageSource, { kind: "connected-server" }>

/**
 * THE one place that names the default server image: the registry reference the installer pulls when nothing else is
 * available. The source order is: environment (GORA_SERVER_IMAGE / _TAR) > the image bundled into the build >
 * the connected Gora server > this reference. Release step: publish the image under your organisation's registry
 * namespace and set it here, or (without rebuilding) set `GORA_REGISTRY_REF` at run time; a digest-pinned reference
 * (`ghcr.io/<org>/gora-server@sha256:<digest>`) is preferred. Releases publish the image to
 * `ghcr.io/coytex/gora-server`; set `GORA_SERVER_IMAGE` to use another registry or a locally built image. Empty means "no default registry image".
 */
export const DEFAULT_SERVER_IMAGE = "ghcr.io/coytex/gora-server:latest"

export const PUBLIC_REGISTRY_REF = DEFAULT_SERVER_IMAGE

/** The tag an image file picked by the owner gets on the host when its own tag is unknown. */
export const IMPORTED_IMAGE_REF = "gora-server:imported"

/** Where the chosen image comes from, as the check list names it. */
export type ImageOrigin = "env" | "connected" | "registry" | "file" | "custom-registry" | "none"

/** What the owner asked for in «Дополнительно»; "auto" keeps the first source that exists. */
export type ImageRequest = { kind: "auto" } | { kind: "file"; path: string } | { kind: "registry"; ref: string }

export interface ImageChoice {
  origin: ImageOrigin
  /** The image tag or registry reference; null when nothing is available. */
  ref: string | null
  /** File name for a picked file (never the full path). */
  fileName?: string
}

export interface ImageCandidates {
  /** (a) GORA_SERVER_IMAGE / _TAR of this build. */
  env: ImageSource | null
  /** (b) the Gora server this desktop is connected to, when it can serve its image. */
  connected: { ref: string } | null
  /** (c) the configurable public registry reference ("" while unpublished). */
  registryRef: string
}

/** Image files the owner may pick in «Дополнительно». */
export const IMAGE_FILE_EXTENSIONS = [".tar", ".tar.gz", ".tgz"] as const

export function isUnsetImage(source: { ref: string }): boolean {
  return source.ref === UNSET_IMAGE_REF
}

/**
 * The image source, in order: the environment of this build, the connected Gora server, the public registry. An explicit
 * request from «Дополнительно» (a local file or a registry reference) wins over all three. `source` is null when
 * nothing is available, and the check row then says what to do.
 */
export function selectImageSource(candidates: ImageCandidates, request: ImageRequest = { kind: "auto" }): { source: ImageSource | null; choice: ImageChoice } {
  if (request.kind === "file") {
    const path = request.path.trim()
    if (path) {
      const fileName = path.split(/[\\/]/).pop() || path
      return { source: { kind: "local-tar", ref: IMPORTED_IMAGE_REF, tarPath: path }, choice: { origin: "file", ref: IMPORTED_IMAGE_REF, fileName } }
    }
  }
  if (request.kind === "registry") {
    const ref = request.ref.trim()
    if (ref) {
      const at = ref.indexOf("@")
      return { source: at > 0 ? { kind: "registry", ref, digest: ref.slice(at + 1) } : { kind: "registry", ref }, choice: { origin: "custom-registry", ref } }
    }
  }
  if (candidates.env && !isUnsetImage(candidates.env)) return { source: candidates.env, choice: { origin: "env", ref: candidates.env.ref } }
  if (candidates.connected?.ref) return { source: { kind: "connected-server", ref: candidates.connected.ref }, choice: { origin: "connected", ref: candidates.connected.ref } }
  const registry = candidates.registryRef.trim()
  if (registry) {
    const at = registry.indexOf("@")
    return { source: at > 0 ? { kind: "registry", ref: registry, digest: registry.slice(at + 1) } : { kind: "registry", ref: registry }, choice: { origin: "registry", ref: registry } }
  }
  return { source: null, choice: { origin: "none", ref: null } }
}
