"use client"

/**
 * The interactive 3D viewer of Files: a .glb / .gltf read through the same
 * path as every other file (gora-asset://files/raw, which streams server files)
 * and shown with three.js (orbit / zoom / pan, no network: anything the model
 * references other than its own folder or embedded data is blocked). Loaded
 * lazily so three.js is only fetched when a model is opened, and everything it
 * allocated (GPU buffers, textures, the WebGL context) is released on close.
 */
import { useEffect, useRef, useState } from "react"
import {
  Box3, DirectionalLight, GridHelper, HemisphereLight, LoadingManager, Material, Mesh, PerspectiveCamera, Scene, Sphere, Texture, Vector3, WebGLRenderer,
} from "three"
import { OrbitControls } from "three/addons/controls/OrbitControls.js"
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js"
import { useT } from "../../lib/i18n"
import { rawUrl } from "./files-format"

const RESOURCE_BASE = "gora-model://resource/"

/** Where a model's relative resource (.bin, texture) lives: next to it in Files; anything else is blocked. */
export function resolveModelResource(url: string, modelPath: string): string {
  if (url.startsWith("data:") || url.startsWith("blob:")) return url
  if (!url.startsWith(RESOURCE_BASE)) return "data:,"
  const relative = decodeURIComponent(url.slice(RESOURCE_BASE.length).split(/[?#]/)[0] ?? "")
  const slash = modelPath.lastIndexOf("/")
  const folder = slash >= 0 ? modelPath.slice(0, slash) : ""
  const parts = (folder ? folder.split("/") : []).filter(Boolean)
  for (const part of relative.split("/")) {
    if (part === "" || part === ".") continue
    if (part === "..") parts.pop()
    else parts.push(part)
  }
  return rawUrl(parts.join("/"))
}

type Status = "loading" | "ready" | "failed" | "nowebgl" | "empty"

function disposeObject(root: Scene): void {
  root.traverse((object) => {
    const mesh = object as Mesh
    mesh.geometry?.dispose()
    const materials = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : []
    for (const material of materials as Material[]) {
      for (const value of Object.values(material)) if (value instanceof Texture) value.dispose()
      material.dispose()
    }
  })
}

export default function ModelCanvas({ path, version }: { path: string; version?: number }) {
  const t = useT()
  const host = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState<Status>("loading")

  useEffect(() => {
    const element = host.current
    if (!element) return
    setStatus("loading")
    let renderer: WebGLRenderer
    try {
      renderer = new WebGLRenderer({ antialias: true, alpha: true })
    } catch {
      setStatus("nowebgl")
      return
    }
    let disposed = false
    const abort = new AbortController()
    const scene = new Scene()
    const camera = new PerspectiveCamera(40, 1, 0.01, 1000)
    scene.add(camera)
    scene.add(new HemisphereLight(0xffffff, 0x555566, 1.6))
    const key = new DirectionalLight(0xffffff, 2.2)
    key.position.set(2, 3, 4)
    camera.add(key)
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.domElement.className = "files-model-canvas"
    element.appendChild(renderer.domElement)
    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = false
    let home: { position: Vector3; target: Vector3 } | null = null
    const render = () => { if (!disposed) renderer.render(scene, camera) }
    controls.addEventListener("change", render)

    const resize = () => {
      const width = element.clientWidth || 640
      const height = element.clientHeight || 480
      renderer.setSize(width, height, false)
      camera.aspect = width / height
      camera.updateProjectionMatrix()
      render()
    }
    resize()
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(resize)
    observer?.observe(element)
    const fit = () => {
      if (!home) return
      camera.position.copy(home.position)
      controls.target.copy(home.target)
      controls.update()
      render()
    }
    renderer.domElement.addEventListener("dblclick", fit)

    const manager = new LoadingManager()
    manager.setURLModifier((url) => resolveModelResource(url, path))
    fetch(rawUrl(path, version), { signal: abort.signal })
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        return response.arrayBuffer()
      })
      .then((buffer) => new Promise<{ scene: Scene }>((resolve, reject) => {
        new GLTFLoader(manager).parse(buffer, RESOURCE_BASE, (gltf) => resolve(gltf as unknown as { scene: Scene }), reject)
      }))
      .then((gltf) => {
        if (disposed) { disposeObject(gltf.scene); return }
        scene.add(gltf.scene)
        const box = new Box3().setFromObject(gltf.scene)
        if (box.isEmpty()) { setStatus("empty"); return }
        const sphere = box.getBoundingSphere(new Sphere())
        const radius = Math.max(sphere.radius, 1e-3)
        const distance = (radius / Math.sin((camera.fov * Math.PI) / 360)) * 1.15
        camera.near = radius / 100
        camera.far = radius * 100
        camera.position.copy(sphere.center).add(new Vector3(1, 0.65, 1.2).normalize().multiplyScalar(distance))
        controls.target.copy(sphere.center)
        controls.update()
        home = { position: camera.position.clone(), target: sphere.center.clone() }
        const grid = new GridHelper(radius * 4, 16, 0x888888, 0x666666)
        grid.position.set(sphere.center.x, box.min.y, sphere.center.z)
        ;(grid.material as Material).opacity = 0.35
        ;(grid.material as Material).transparent = true
        scene.add(grid)
        camera.updateProjectionMatrix()
        render()
        setStatus("ready")
      })
      .catch((error: unknown) => {
        if (disposed || (error as { name?: string })?.name === "AbortError") return
        setStatus("failed")
      })

    return () => {
      disposed = true
      abort.abort()
      observer?.disconnect()
      renderer.domElement.removeEventListener("dblclick", fit)
      controls.removeEventListener("change", render)
      controls.dispose()
      disposeObject(scene)
      renderer.dispose()
      renderer.forceContextLoss?.()
      renderer.domElement.remove()
    }
  }, [path, version])

  return (
    <div className="files-model-stage" ref={host} data-status={status}>
      {status === "loading" && <p className="files-muted files-model-note">{t("files.viewer.model3dLoading")}</p>}
      {status === "failed" && <p className="files-muted files-model-note">{t("files.viewer.model3dFailed")}</p>}
      {status === "empty" && <p className="files-muted files-model-note">{t("files.viewer.model3dFailed")}</p>}
      {status === "nowebgl" && <p className="files-muted files-model-note">{t("files.viewer.model3dNoWebgl")}</p>}
      {status === "ready" && <p className="files-model-help text-caption text-ink-secondary">{t("files.viewer.model3dHelp")}</p>}
    </div>
  )
}
