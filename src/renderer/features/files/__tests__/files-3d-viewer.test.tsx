// @vitest-environment jsdom
/**
 * File-type routing of Files for 3D: .glb/.gltf open in the model viewer, .blend
 * shows the newest preview render of the scene (or a hint), and the side
 * preview does not start WebGL.
 */
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({ previews: [] as Array<{ name: string; path: string; kind: string; mtimeMs: number }>, listCalls: [] as unknown[] }))
vi.mock("../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({}),
    fileManager: {
      readText: { useQuery: () => ({ data: undefined, isLoading: false, error: null, refetch: async () => {} }) },
      list: {
        useQuery: (input: unknown, options?: { enabled?: boolean }) => {
          state.listCalls.push(input)
          return { data: options?.enabled === false ? undefined : { entries: state.previews }, isLoading: false, error: null }
        },
      },
    },
  },
}))
vi.mock("../files-model-canvas", () => ({
  default: (props: { path: string; version?: number }) => <div data-testid="model-canvas" data-path={props.path} data-version={String(props.version)} />,
}))

import { TooltipProvider } from "../../../components/ui/tooltip"
import { FilePreviewMedia } from "../files-preview"
import { FilesViewer, viewable, type FilesViewerProps } from "../files-viewer"
import { isEditable, previewKind, rawUrl, type FileEntryLike } from "../files-format"

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
})

let container: HTMLDivElement | null = null
afterEach(() => { container?.remove(); container = null; state.previews = []; state.listCalls = [] })

const file = (name: string, extra: Partial<FileEntryLike> = {}): FileEntryLike => ({ name, path: `projects/demo/blender/${name}`, kind: "file", size: 1000, mtimeMs: 1_700_000_000_000, mime: null, ...extra })

function mountViewer(entry: FileEntryLike) {
  container = document.createElement("div")
  document.body.appendChild(container)
  const props: FilesViewerProps = {
    entry, index: 0, count: 1, detailsOpen: false, onPrev: null, onNext: null, onClose: vi.fn(), onEdit: null, onOpenInApp: null,
    onDownload: vi.fn(), onAttach: vi.fn(), onDetails: vi.fn(), onTrash: null,
  }
  const root = createRoot(container)
  act(() => root.render(<TooltipProvider><FilesViewer {...props} /></TooltipProvider>))
  return { props, root }
}

describe("preview kind routing", () => {
  it.each([
    ["scene.glb", "model/gltf-binary", "model"],
    ["scene.GLTF", "model/gltf+json", "model"],
    ["scene.gltf", "application/json", "model"],
    ["scene.blend", "application/x-blender", "blend"],
    ["scene.blend", null, "blend"],
    ["notes.json", "application/json", "text"],
    ["a.fbx", null, "none"],
    ["a.png", "image/png", "image"],
  ] as const)("%s (%s) is %s", (name, mime, kind) => {
    expect(previewKind({ name, mime, kind: "file" })).toBe(kind)
  })

  it("opens models and Blender scenes in the viewer, folders never", () => {
    expect(viewable(file("a.glb"))).toBe(true)
    expect(viewable(file("a.blend"))).toBe(true)
    expect(viewable(file("a.fbx"))).toBe(false)
    expect(viewable(file("a.glb", { kind: "dir" }))).toBe(false)
  })

  it("keeps .gltf (JSON) editable as text, but not binary glb or blend", () => {
    expect(isEditable(file("a.gltf", { mime: "model/gltf+json" }))).toBe(true)
    expect(isEditable(file("a.glb"))).toBe(false)
    expect(isEditable(file("a.blend"))).toBe(false)
  })
})

describe("FilesViewer", () => {
  it("opens a .glb in the interactive 3D viewer", async () => {
    mountViewer(file("scene.glb", { mime: "model/gltf-binary" }))
    await vi.waitFor(() => expect(container!.querySelector("[data-testid=model-canvas]")).not.toBeNull())
    const canvas = container!.querySelector("[data-testid=model-canvas]") as HTMLElement
    expect(canvas.dataset.path).toBe("projects/demo/blender/scene.glb")
    expect(canvas.dataset.version).toBe("1700000000000")
  })

  it("offers a download instead of loading a huge model into memory", () => {
    mountViewer(file("huge.glb", { size: 200 * 1024 * 1024 }))
    expect(container!.querySelector("[data-testid=model-canvas]")).toBeNull()
    expect(container!.querySelector(".files-viewer-other")).not.toBeNull()
  })

  it("shows the newest preview render of a .blend scene from the previews folder next to it", () => {
    state.previews = [
      { name: "scene-2026-11-11T02-00-00-000Z.png", path: "projects/demo/blender/previews/scene-2026-11-11T02-00-00-000Z.png", kind: "file", mtimeMs: 5 },
      { name: "other-2026-11-11.png", path: "projects/demo/blender/previews/other-2026-11-11.png", kind: "file", mtimeMs: 9 },
      { name: "scene-2025-01-01T00-00-00-000Z.png", path: "projects/demo/blender/previews/scene-2025-01-01T00-00-00-000Z.png", kind: "file", mtimeMs: 1 },
    ]
    mountViewer(file("scene.blend"))
    expect(state.listCalls[0]).toMatchObject({ path: "projects/demo/blender/previews", sort: "mtime", direction: "desc" })
    const image = container!.querySelector("img") as HTMLImageElement
    expect(image.getAttribute("src")).toBe(rawUrl("projects/demo/blender/previews/scene-2026-11-11T02-00-00-000Z.png", 5))
  })

  it("explains how to get a preview when the scene has none", () => {
    mountViewer(file("scene.blend"))
    expect(container!.querySelector("img")).toBeNull()
    expect(container!.textContent).toContain("render_preview")
  })
})

describe("side preview", () => {
  it("does not start WebGL for a model: a placeholder asks to open it", () => {
    container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    act(() => root.render(<FilePreviewMedia entry={file("scene.glb")} />))
    expect(container.querySelector("[data-testid=model-canvas]")).toBeNull()
    expect(container.querySelector(".files-empty")).not.toBeNull()
  })
})
