#!/usr/bin/env node
/**
 * End-to-end check of the Blender MCP without any Gora chat: starts the bundled
 * server over stdio exactly as the agent engines do (node server-dist/blender-mcp.cjs
 * with the GORA_BLENDER_* environment), then builds a scene, renders a preview and
 * exports a glb. Run inside the environment that has Blender, e.g.:
 *
 *   docker exec -u 999:995 gora-server node <repo>/scripts/blender-mcp-e2e.mjs [--keep-glb <file>] [--keep-preview <file>]
 *
 * Prints one timing line per step. Exit code 1 if any step fails.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js"
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const bundle = join(ROOT, "server-dist", "blender-mcp.cjs")
const toolsRoot = process.env.GORA_BLENDER_TOOLS_ROOT ?? "/srv/gora/profile/tools/blender"
const keepIndex = process.argv.indexOf("--keep-glb")
const keepGlb = keepIndex > 0 ? process.argv[keepIndex + 1] : null
const pngIndex = process.argv.indexOf("--keep-preview")
const keepPng = pngIndex > 0 ? process.argv[pngIndex + 1] : null

const project = mkdtempSync(join(tmpdir(), "gora-blender-e2e-"))
const failures = []
const check = (label, condition, detail = "") => {
  console.log(`${condition ? "PASS" : "FAIL"}  ${label}${detail ? `  ${detail}` : ""}`)
  if (!condition) failures.push(label)
}

const transport = new StdioClientTransport({
  command: "node",
  args: [bundle],
  cwd: project,
  env: {
    ...getDefaultEnvironment(),
    GORA_BLENDER_BIN: join(toolsRoot, "current", "blender"),
    GORA_BLENDER_LIBS: join(toolsRoot, "libs-bookworm"),
    GORA_BLENDER_PROJECT_DIR: project,
  },
})
const client = new Client({ name: "blender-e2e", version: "1.0.0" })
await client.connect(transport)

async function call(name, args = {}) {
  const started = performance.now()
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 180_000 })
  const ms = Math.round(performance.now() - started)
  const text = result.content.find((item) => item.type === "text")?.text ?? ""
  let data = null
  try { data = JSON.parse(text) } catch { /* plain text error */ }
  return { ms, data, text, isError: Boolean(result.isError), content: result.content }
}

const tools = (await client.listTools()).tools
console.log(`tools (${tools.length}): ${tools.map((tool) => tool.name).join(", ")}`)
check("lists the expected tools", ["scene_info", "run_python", "create_primitive", "set_camera", "render_preview", "render_final", "export_model", "import_model"].every((name) => tools.some((tool) => tool.name === name)))

let step = await call("create_primitive", { kind: "cube", name: "Base", size: 2, location: [0, 0, 1], material: { name: "Terracotta", base_color: "#c4572f", roughness: 0.6 } })
console.log(`cold start + first primitive: ${step.ms} ms`)
check("first primitive created", !step.isError && step.data?.changes?.objects_added?.includes("Base"), step.text.slice(0, 200))
const coldMs = step.ms

step = await call("create_primitive", { kind: "uv_sphere", name: "Ball", size: 1.4, location: [2.2, 0.3, 0.7], color: "#2f6fc4", material: { metallic: 0.8, roughness: 0.25 } })
console.log(`warm primitive: ${step.ms} ms`)
check("second primitive created (warm process)", !step.isError && step.data?.changes?.objects_added?.includes("Ball"))
const warmMs = step.ms

step = await call("create_primitive", { kind: "plane", name: "Floor", size: 12, color: "#d9d9d9" })
check("floor created", !step.isError)
step = await call("add_light", { kind: "sun", energy: 4, rotation_degrees: [50, 0, 35] })
check("light added", !step.isError)
step = await call("frame_selected", { names: ["Base", "Ball"], azimuth_deg: 35, elevation_deg: 22 })
check("camera framed", !step.isError && step.data?.camera === "Camera", step.text.slice(0, 160))

step = await call("scene_info")
check("scene_info lists 5 objects", step.data?.objects?.length === 5, `objects=${step.data?.objects?.map((o) => o.name).join(",")}`)
check("scene saved in <project>/blender/scene.blend", existsSync(join(project, "blender", "scene.blend")))

step = await call("run_python", { code: "o = bpy.data.objects['Ball']\no.location.z += 0.1\nprint('moved', o.location.z)\nresult = len(bpy.data.objects)" })
check("run_python works and reports a diff", !step.isError && step.data?.result === 5 && /moved/.test(step.data?.stdout ?? ""), step.text.slice(0, 220))
step = await call("run_python", { code: "bpy.data.objects.remove(bpy.data.objects['Base'])\nraise RuntimeError('boom')" })
check("run_python error is reported", step.isError && /boom/.test(step.text))
step = await call("scene_info")
check("a failed run_python reverts the scene (Base is back)", step.data?.objects?.some((o) => o.name === "Base"))

step = await call("render_preview", {})
console.log(`render_preview 640x360 / 24 samples: ${step.ms} ms (tool call, warm process)`)
check("preview rendered", !step.isError && step.data?.path && existsSync(step.data.path) && readFileSync(step.data.path).subarray(1, 4).toString() === "PNG", step.text.slice(0, 200))
check("preview returned an inline image", step.content.some((item) => item.type === "image"))
const previewMs = step.ms
const previewPath = step.data?.path
if (previewPath && keepPng) copyFileSync(previewPath, keepPng)
step = await call("render_preview", {})
console.log(`render_preview again: ${step.ms} ms`)
const previewAgainMs = step.ms

step = await call("export_model", { format: "glb" })
check("glb exported", !step.isError && existsSync(step.data?.path ?? "") && readFileSync(step.data.path).subarray(0, 4).toString() === "glTF", step.text.slice(0, 200))
if (keepGlb && step.data?.path) copyFileSync(step.data.path, keepGlb)
for (const format of ["fbx", "obj", "stl"]) {
  const exported = await call("export_model", { format, name: "all" })
  check(`${format} exported`, !exported.isError && statSync(exported.data.path).size > 100, exported.text.slice(0, 160))
}
const imported = await call("import_model", { path: step.data?.path ?? "", scene: "imported" })
check("glb imported into another scene", !imported.isError && imported.data?.changes?.objects_added?.length >= 3, imported.text.slice(0, 200))

// Paths outside the project are refused.
let bad = await call("import_model", { path: "/etc/passwd" })
check("import outside the project is refused", bad.isError && /outside the allowed/.test(bad.text), bad.text.slice(0, 120))
bad = await call("export_model", { path: "/tmp/escape.glb", format: "glb" })
check("export outside the project is refused", bad.isError && /outside the allowed/.test(bad.text), bad.text.slice(0, 120))
symlinkSync("/etc", join(project, "link-out"))
bad = await call("import_model", { path: join(project, "link-out", "passwd.glb") })
check("a symlink out of the project is refused", bad.isError, bad.text.slice(0, 120))
bad = await call("create_primitive", { kind: "cube", scene: "../evil" })
check("a scene name with a path is refused", bad.isError)

// Timeout: Blender is stopped, the scene survives, the next call restarts it.
step = await call("run_python", { code: "import time\ntime.sleep(30)", timeout_s: 2 })
check("a long run_python times out", step.isError && /longer than/.test(step.text), `${step.ms} ms`)
step = await call("scene_info")
check("the scene is intact after the timeout and Blender restarts", step.data?.objects?.length === 5)

// Final render as a background job.
step = await call("render_final", { samples: 8, width: 160, height: 90, wait_seconds: 0 })
check("render_final returns a job at once", !step.isError && step.data?.job_id && step.ms < 5000, `${step.ms} ms ${step.data?.status}`)
const jobId = step.data?.job_id
let job = step.data
for (let i = 0; i < 80 && job && (job.status === "queued" || job.status === "running"); i += 1) {
  await new Promise((resolve) => setTimeout(resolve, 500))
  job = (await call("render_job", { job_id: jobId })).data
}
check("the job finishes with a PNG", job?.status === "done" && job.files?.length === 1 && existsSync(job.files[0]), JSON.stringify(job).slice(0, 300))
step = await call("render_final", { samples: 5000 })
check("render_final refuses samples above the cap", step.isError)
step = await call("list_outputs")
check("list_outputs sees scenes, previews, exports", step.data?.scenes?.length >= 2 && step.data?.previews?.length >= 1 && step.data?.exports?.length >= 1)

console.log(`TIMINGS cold_start_first_call_ms=${coldMs} warm_call_ms=${warmMs} preview_ms=${previewMs} preview_again_ms=${previewAgainMs}`)
await client.close()
rmSync(project, { recursive: true, force: true })
if (failures.length) {
  console.log(`FAILED: ${failures.join("; ")}`)
  process.exit(1)
}
console.log("ALL PASSED")
