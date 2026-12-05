import { describe, expect, it } from "vitest"
import { DEFAULT_IMAGE_SOURCE, DEFAULT_SERVER_IMAGE, IMPORTED_IMAGE_REF, UNSET_IMAGE_REF, selectImageSource, type ImageCandidates } from "../config"

const none: ImageCandidates = { env: null, connected: null, registryRef: "" }

describe("selectImageSource", () => {
  it("(a) the environment of this build comes first", () => {
    const picked = selectImageSource({ env: { kind: "local-tar", ref: "gora-server:dev", tarPath: "/tmp/i.tar" }, connected: { ref: "gora-server:9" }, registryRef: "ghcr.io/x/y:1" })
    expect(picked.choice).toEqual({ origin: "env", ref: "gora-server:dev" })
    expect(picked.source).toMatchObject({ kind: "local-tar" })
  })

  it("an unset environment placeholder counts as nothing", () => {
    expect(selectImageSource({ ...none, env: DEFAULT_IMAGE_SOURCE }).choice.origin).toBe("none")
    expect(selectImageSource({ env: { kind: "registry", ref: UNSET_IMAGE_REF }, connected: { ref: "gora-server:9" }, registryRef: "" }).choice.origin).toBe("connected")
  })

  it("(b) the connected Gora server comes before the registry", () => {
    const picked = selectImageSource({ ...none, connected: { ref: "gora-server:9" }, registryRef: "ghcr.io/x/y:1" })
    expect(picked.choice).toEqual({ origin: "connected", ref: "gora-server:9" })
    expect(picked.source).toEqual({ kind: "connected-server", ref: "gora-server:9" })
  })

  it("(c) the public registry reference is used when it is set, with its digest", () => {
    expect(selectImageSource({ ...none, registryRef: "ghcr.io/gora/server:1" }).source).toEqual({ kind: "registry", ref: "ghcr.io/gora/server:1" })
    expect(selectImageSource({ ...none, registryRef: "ghcr.io/gora/server:1@sha256:abc" }).source).toEqual({ kind: "registry", ref: "ghcr.io/gora/server:1@sha256:abc", digest: "sha256:abc" })
  })

  it("with no source at all the choice is «none» and there is nothing to install from", () => {
    expect(selectImageSource(none)).toEqual({ source: null, choice: { origin: "none", ref: null } })
    expect(selectImageSource({ ...none, registryRef: "   " }).source).toBeNull()
  })

  it("the owner's file wins over every automatic source and keeps only the file name in the choice", () => {
    const picked = selectImageSource({ env: { kind: "present", ref: "gora-server:dev" }, connected: { ref: "gora-server:9" }, registryRef: "x/y:1" }, { kind: "file", path: "/Users/me/Downloads/gora.tar.gz" })
    expect(picked.source).toEqual({ kind: "local-tar", ref: IMPORTED_IMAGE_REF, tarPath: "/Users/me/Downloads/gora.tar.gz" })
    expect(picked.choice).toEqual({ origin: "file", ref: IMPORTED_IMAGE_REF, fileName: "gora.tar.gz" })
  })

  it("a registry reference typed by the owner wins too", () => {
    expect(selectImageSource({ ...none, connected: { ref: "gora-server:9" } }, { kind: "registry", ref: "reg.example/gora:2" }).choice).toEqual({ origin: "custom-registry", ref: "reg.example/gora:2" })
  })

  it("an empty request falls back to the automatic order", () => {
    expect(selectImageSource({ ...none, connected: { ref: "gora-server:9" } }, { kind: "file", path: "  " }).choice.origin).toBe("connected")
    expect(selectImageSource({ ...none, connected: { ref: "gora-server:9" } }, { kind: "auto" }).choice.origin).toBe("connected")
  })
})

describe("DEFAULT_SERVER_IMAGE", () => {
  it("is the last source: env, then the connected server, then the default registry reference", () => {
    const ref = "ghcr.io/x/gora-server@sha256:abc"
    expect(selectImageSource({ env: null, connected: null, registryRef: ref }).choice).toMatchObject({ origin: "registry", ref })
    expect(selectImageSource({ env: null, connected: { ref: "gora-server:9" }, registryRef: ref }).choice.origin).toBe("connected")
    expect(selectImageSource({ env: { kind: "local-tar", ref: "g:1", tarPath: "/b.tar" }, connected: { ref: "gora-server:9" }, registryRef: ref }).choice.origin).toBe("env")
    expect(typeof DEFAULT_SERVER_IMAGE).toBe("string")
  })
})
