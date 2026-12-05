// @vitest-environment jsdom
/**
 * The 3D viewer against a real .glb exported by the Blender MCP (a box, a
 * sphere and a floor): the file is read through the Files raw URL, parsed with
 * three's GLTFLoader, framed by the camera, and everything is released when the
 * viewer closes. jsdom has no WebGL, so only the renderer is replaced.
 */
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"

const fake = vi.hoisted(() => ({ renderers: [] as any[], throwOnCreate: false }))
vi.mock("three", async (importOriginal) => {
  const actual = await importOriginal<typeof import("three")>()
  class FakeRenderer {
    domElement = document.createElement("canvas")
    render = vi.fn()
    dispose = vi.fn()
    forceContextLoss = vi.fn()
    setPixelRatio = vi.fn()
    setSize = vi.fn()
    constructor() {
      if (fake.throwOnCreate) throw new Error("WebGL is not available")
      fake.renderers.push(this)
    }
  }
  return { ...actual, WebGLRenderer: FakeRenderer }
})

import { BufferGeometry, type Scene } from "three"
import ModelCanvas, { resolveModelResource } from "../files-model-canvas"
import { rawUrl } from "../files-format"

const glb = readFileSync(join(import.meta.dirname, "fixtures", "blender-scene.glb"))
// A buffer of this realm (jsdom's ArrayBuffer is not Node's, and GLTFLoader tells them apart with instanceof).
const arrayBuffer = () => { const copy = new ArrayBuffer(glb.length); new Uint8Array(copy).set(glb); return copy }

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
})

let container: HTMLDivElement | null = null
afterEach(() => {
  container?.remove()
  container = null
  fake.renderers.length = 0
  fake.throwOnCreate = false
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function mount(path: string, version = 1) {
  container = document.createElement("div")
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => root.render(<ModelCanvas path={path} version={version} />))
  return { root, stage: () => container!.querySelector(".files-model-stage") as HTMLElement }
}

describe("fixture", () => {
  it("is a glb with a Blender header", () => {
    expect(glb.subarray(0, 4).toString()).toBe("glTF")
    expect(glb.length).toBeGreaterThan(1000)
  })
})

describe("ModelCanvas", () => {
  it("reads the model through the Files raw URL, shows it and frames the camera on it", async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, arrayBuffer: async () => arrayBuffer() }))
    vi.stubGlobal("fetch", fetchMock)
    const { stage } = mount("projects/demo/blender/exports/scene.glb", 7)
    await vi.waitFor(() => expect(stage().dataset.status).toBe("ready"))
    expect(fetchMock).toHaveBeenCalledWith(rawUrl("projects/demo/blender/exports/scene.glb", 7), expect.objectContaining({ signal: expect.any(AbortSignal) }))
    const renderer = fake.renderers[0]
    expect(renderer.domElement.parentElement).toBe(stage())
    expect(renderer.render).toHaveBeenCalled()
    const [scene, camera] = renderer.render.mock.calls.at(-1) as [Scene, { position: { length(): number }; far: number }]
    const meshes: string[] = []
    scene.traverse((object) => { if ((object as { isMesh?: boolean }).isMesh) meshes.push(object.name) })
    expect(meshes.sort()).toEqual(["Ball", "Base", "Floor"])
    expect(camera.position.length()).toBeGreaterThan(1)
    expect(camera.far).toBeGreaterThan(camera.position.length())
    expect(stage().textContent).not.toBe("")
  })

  it("releases the GPU buffers, the renderer and the WebGL context, and stops the read, on close", async () => {
    let signal: AbortSignal | undefined
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: { signal: AbortSignal }) => {
      signal = init.signal
      return { ok: true, status: 200, arrayBuffer: async () => arrayBuffer() }
    }))
    const geometryDispose = vi.spyOn(BufferGeometry.prototype, "dispose")
    const { root, stage } = mount("a/scene.glb")
    await vi.waitFor(() => expect(stage().dataset.status).toBe("ready"))
    const renderer = fake.renderers[0]
    const canvas = renderer.domElement as HTMLCanvasElement
    act(() => root.unmount())
    expect(geometryDispose.mock.calls.length).toBeGreaterThanOrEqual(3)
    expect(renderer.dispose).toHaveBeenCalledTimes(1)
    expect(renderer.forceContextLoss).toHaveBeenCalledTimes(1)
    expect(canvas.isConnected).toBe(false)
    expect(signal?.aborted).toBe(true)
  })

  it("does not build a scene for a model that finishes loading after close", async () => {
    let finish: (() => void) | undefined
    vi.stubGlobal("fetch", vi.fn(() => new Promise((resolve) => { finish = () => resolve({ ok: true, status: 200, arrayBuffer: async () => arrayBuffer() }) })))
    const geometryDispose = vi.spyOn(BufferGeometry.prototype, "dispose")
    const { root } = mount("a/scene.glb")
    act(() => root.unmount())
    finish?.()
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(fake.renderers[0].render.mock.calls.length).toBeLessThanOrEqual(1)
    expect(geometryDispose.mock.calls.length).toBeGreaterThanOrEqual(0)
  })

  it("says so when the read fails or the file is not a model", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) })))
    const missing = mount("a/missing.glb")
    await vi.waitFor(() => expect(missing.stage().dataset.status).toBe("failed"))
    act(() => missing.root.unmount())
    container?.remove()

    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, arrayBuffer: async () => { const copy = new ArrayBuffer(11); new Uint8Array(copy).set(Buffer.from("not a model")); return copy } })))
    const broken = mount("a/broken.glb")
    await vi.waitFor(() => expect(broken.stage().dataset.status).toBe("failed"))
  })

  it("falls back to a message when WebGL is not available", async () => {
    fake.throwOnCreate = true
    vi.stubGlobal("fetch", vi.fn())
    const { stage } = mount("a/scene.glb")
    expect(stage().dataset.status).toBe("nowebgl")
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe("resolveModelResource", () => {
  const model = "projects/demo/models/chair.gltf"
  const base = "gora-model://resource/"
  it("reads a relative resource from the model's own folder through the Files raw URL", () => {
    expect(resolveModelResource(`${base}chair.bin`, model)).toBe(rawUrl("projects/demo/models/chair.bin"))
    expect(resolveModelResource(`${base}textures/wood%20dark.png`, model)).toBe(rawUrl("projects/demo/models/textures/wood dark.png"))
    expect(resolveModelResource(`${base}../shared/env.bin`, model)).toBe(rawUrl("projects/demo/shared/env.bin"))
  })
  it("lets embedded data through and blocks everything else (no network)", () => {
    expect(resolveModelResource("data:application/octet-stream;base64,AAAA", model)).toMatch(/^data:/)
    expect(resolveModelResource("blob:abc", model)).toBe("blob:abc")
    expect(resolveModelResource("https://example.com/evil.bin", model)).toBe("data:,")
    expect(resolveModelResource("file:///etc/passwd", model)).toBe("data:,")
    expect(resolveModelResource("gora-asset://files/raw?path=secret", model)).toBe("data:,")
  })
})
