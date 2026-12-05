import { DEFAULT_SERVER_IMAGE } from "../../../../shared/server-installer/config"
import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { UNSET_IMAGE_REF } from "../../../../shared/server-installer"
import { checkImageFile, downloadServerImage, envImageCandidates, probeConnectedImage, type ServerResourceFetcher } from "../image-source"

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "gora-image-source-")) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const fetcher = (handler: (path: string) => Response | Promise<Response>): ServerResourceFetcher => ({ fetchServerResource: async (path) => handler(path) })

describe("probeConnectedImage", () => {
  it("returns the reference of a connected server that can serve its image", async () => {
    const seen: string[] = []
    const got = await probeConnectedImage(fetcher((path) => { seen.push(path); return json({ available: true, ref: "gora-server:1.2" }) }))
    expect(got).toEqual({ ref: "gora-server:1.2" })
    expect(seen).toEqual(["/installer/image-info"])
  })

  it("is null when not connected, unavailable, refused, malformed or when the call throws (a local runtime has no server)", async () => {
    expect(await probeConnectedImage(null)).toBeNull()
    expect(await probeConnectedImage(fetcher(() => json({ available: false, reason: "no-docker" })))).toBeNull()
    expect(await probeConnectedImage(fetcher(() => json({ error: "forbidden" }, 403)))).toBeNull()
    expect(await probeConnectedImage(fetcher(() => json({ available: true })))).toBeNull()
    expect(await probeConnectedImage({ fetchServerResource: async () => { throw new Error("This Gora runs on the local runtime") } })).toBeNull()
  })
})

describe("downloadServerImage", () => {
  it("writes the stream to the file, reports the bytes, and leaves no .part behind", async () => {
    const dest = join(dir, "image.tar.gz")
    const progress: number[] = []
    await downloadServerImage(fetcher(() => new Response(Buffer.from("0123456789"))), dest, (bytes) => progress.push(bytes))
    expect(readFileSync(dest, "utf8")).toBe("0123456789")
    expect(progress.at(-1)).toBe(10)
    expect(existsSync(`${dest}.part`)).toBe(false)
  })

  it("fails without leaving a file when the server refuses, sends nothing, or the stream breaks", async () => {
    const dest = join(dir, "image.tar.gz")
    await expect(downloadServerImage(fetcher(() => json({ error: "image_unavailable" }, 409)), dest, () => undefined)).rejects.toThrow(/409/)
    await expect(downloadServerImage(fetcher(() => new Response(new Uint8Array(0))), dest, () => undefined)).rejects.toThrow()
    const broken = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array([1, 2, 3])); controller.error(new Error("cut")) } })
    await expect(downloadServerImage(fetcher(() => new Response(broken)), dest, () => undefined)).rejects.toThrow()
    expect(existsSync(dest)).toBe(false)
    expect(existsSync(`${dest}.part`)).toBe(false)
  })
})

describe("checkImageFile", () => {
  it("accepts a readable .tar, .tar.gz and .tgz, refuses anything else or an empty or missing file", async () => {
    for (const name of ["a.tar", "b.tar.gz", "c.TGZ"]) {
      writeFileSync(join(dir, name), "x")
      await expect(checkImageFile(join(dir, name))).resolves.toBeUndefined()
    }
    writeFileSync(join(dir, "d.zip"), "x")
    await expect(checkImageFile(join(dir, "d.zip"))).rejects.toMatchObject({ code: "invalid-input" })
    writeFileSync(join(dir, "empty.tar"), "")
    await expect(checkImageFile(join(dir, "empty.tar"))).rejects.toThrow()
    await expect(checkImageFile(join(dir, "missing.tar"))).rejects.toThrow()
  })
})

describe("envImageCandidates", () => {
  it("the unset placeholder is no environment image; the registry reference defaults to the public image and follows GORA_REGISTRY_REF", () => {
    expect(envImageCandidates({ image: { kind: "registry", ref: UNSET_IMAGE_REF } }, {})).toEqual({ env: null, registryRef: DEFAULT_SERVER_IMAGE })
    expect(envImageCandidates({ image: { kind: "present", ref: "gora-server:dev" } }, { GORA_REGISTRY_REF: " ghcr.io/gora/server:1 " })).toEqual({ env: { kind: "present", ref: "gora-server:dev" }, registryRef: "ghcr.io/gora/server:1" })
  })
})

describe("a build with no setup still has an image source", () => {
  it("the bundled server image is the environment candidate, so the wizard without any connection is not on 'none'", async () => {
    const { mkdirSync } = await import("node:fs")
    const { readInstallerConfig, bundledImageSource } = await import("../index")
    const { selectImageSource } = await import("../../../../shared/server-installer")
    // With nothing bundled the public image on ghcr is the source: a build with no setup is never on 'none'.
    expect(selectImageSource({ ...envImageCandidates(readInstallerConfig({}, dir)), connected: null }).choice.origin).toBe("registry")
    mkdirSync(join(dir, "server-image"))
    writeFileSync(join(dir, "server-image", "gora-server.tar.gz"), "x")
    expect(bundledImageSource(dir)).toMatchObject({ kind: "local-tar", tarPath: join(dir, "server-image", "gora-server.tar.gz") })
    const picked = selectImageSource({ ...envImageCandidates(readInstallerConfig({}, dir)), connected: null })
    expect(picked.choice.origin).toBe("env")
    expect(picked.source).toMatchObject({ kind: "local-tar" })
  })

  it("GORA_SERVER_IMAGE_TAR alone is enough (the tag inside the file is irrelevant)", async () => {
    const { readInstallerConfig } = await import("../index")
    expect(readInstallerConfig({ GORA_SERVER_IMAGE_TAR: "/x/image.tar.gz" }, undefined).image).toMatchObject({ kind: "local-tar", tarPath: "/x/image.tar.gz" })
  })
})
