/**
 * The Blender MCP server: tool schemas and handlers. Every tool returns text
 * JSON (and, for previews, the image itself); errors come back as `isError`
 * results with a message the agent can act on, never as protocol failures.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import type { BlenderRuntime } from "./config"
import { FINAL_LIMITS, JobManager, normaliseFinalSpec, type JobRecord } from "./jobs"
import { PathValidationError, EXPORT_FORMATS, importFormatOf, resolveInside, safeName } from "./paths"
import { SceneLockTimeoutError } from "./lock"
import { BlenderAbortError, BlenderTimeoutError, ProcessPool, sweepTemp, type RpcReply } from "./process"
import { acquireSlot } from "./slots"

const MAX_TEXT = 20_000
const MAX_INLINE_IMAGE_BYTES = 1_500_000
const MAX_IMPORT_BYTES = 500 * 1024 * 1024
const KEEP_PREVIEWS = 40

type ToolResult = { content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }>; isError?: boolean }

const clip = (text: string): string => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n... [truncated ${text.length - MAX_TEXT} characters]` : text)
const clipStrings = (value: unknown): unknown => {
  if (typeof value === "string") return clip(value)
  if (Array.isArray(value)) return value.map(clipStrings)
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clipStrings(item)]))
  return value
}
const json = (data: unknown): string => clip(JSON.stringify(clipStrings(data), null, 2))
const ok = (data: unknown): ToolResult => ({ content: [{ type: "text", text: json(data) }] })
const fail = (message: string, extra?: unknown): ToolResult => ({ content: [{ type: "text", text: extra ? `${message}\n${json(extra)}` : message }], isError: true })

const SHOW_IMAGE_HINT = "To show an image to the user, pass its absolute path to the show_image tool and paste the markdown it returns into your reply."

const vec3 = z.array(z.number()).length(3)
const color = z.union([z.string().regex(/^#?[0-9a-fA-F]{3}([0-9a-fA-F]{3}([0-9a-fA-F]{2})?)?$/), z.array(z.number().min(0).max(1)).min(3).max(4)])
  .describe("sRGB colour: hex like #ff8800 or [r,g,b(,a)] with 0-1 components")
const sceneArg = z.string().optional().describe('Scene name: the working file <project>/blender/<name>.blend. Default "scene". A scene is created on first use and saved after every change.')
const materialShape = z.object({
  name: z.string().max(64).optional(),
  base_color: color.optional(),
  metallic: z.number().min(0).max(1).optional(),
  roughness: z.number().min(0).max(1).optional(),
  alpha: z.number().min(0).max(1).optional(),
  emission_color: color.optional(),
  emission_strength: z.number().min(0).max(1000).optional(),
})

export interface BlenderServerHandle {
  server: McpServer
  pool: ProcessPool
  jobs: JobManager
  close(): Promise<void>
}

/** Git should not see the transient files: previews, job records, backups and stray core dumps. Written once, never over an existing file. */
const BLENDER_GITIGNORE = "# Written by Gora's Blender MCP. Scenes, exports and final renders stay visible to git on purpose.\njobs/\npreviews/\n*.blend1\ncore\ncore.*\n"
export function ensureBlenderDir(runtime: BlenderRuntime): void {
  mkdirSync(runtime.blenderDir, { recursive: true })
  const file = join(runtime.blenderDir, ".gitignore")
  if (!existsSync(file)) {
    try { writeFileSync(file, BLENDER_GITIGNORE, { flag: "wx" }) } catch { /* read-only or raced: not needed to work */ }
  }
}

export interface BlenderServerOptions {
  /** How to start the detached render runner (see jobs.ts); without it render jobs run inside this process. */
  runner?: { command: string; args: string[] }
}

export function createBlenderMcpServer(runtime: BlenderRuntime, options: BlenderServerOptions = {}): BlenderServerHandle {
  const pool = new ProcessPool(runtime, 2)
  const jobs = new JobManager(runtime, options.runner)
  sweepTemp(runtime)
  const server = new McpServer({ name: "blender", version: "1.0.0" }, {
    instructions:
      "Headless Blender (CPU only) on the Gora server. Build and inspect 3D scenes with these tools; the scene lives in <project>/blender/<scene>.blend and is saved after every change. " +
      `Always look at the result: call render_preview and show it to the user. ${SHOW_IMAGE_HINT}`,
  })

  const scenePath = (scene: string | undefined) => {
    const name = safeName(scene, "scene")
    return { name, path: join(runtime.blenderDir, `${name}.blend`) }
  }
  const timeoutFor = (seconds: number | undefined, fallback = runtime.defaultTimeoutMs) =>
    Math.min(runtime.maxTimeoutMs, Math.max(1000, seconds ? Math.round(seconds * 1000) : fallback))

  /** Run one op on the scene's process; maps timeouts, aborts and path errors to tool errors. */
  async function op(scene: string | undefined, name: string, params: Record<string, unknown>, options: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<{ reply: RpcReply; scene: string } | ToolResult> {
    let target
    try {
      target = scenePath(scene)
      ensureBlenderDir(runtime)
    } catch (error) {
      return fail((error as Error).message)
    }
    try {
      const reply = await pool.get(target.path).call(name, params, { timeoutMs: options.timeoutMs ?? runtime.defaultTimeoutMs, signal: options.signal })
      return { reply, scene: target.name }
    } catch (error) {
      if (error instanceof BlenderTimeoutError || error instanceof BlenderAbortError || error instanceof SceneLockTimeoutError) return fail(error.message)
      return fail(`Blender failed: ${(error as Error).message}`)
    }
  }
  const isResult = (value: unknown): value is ToolResult => typeof value === "object" && value !== null && "content" in value
  const mutation = async (scene: string | undefined, name: string, params: Record<string, unknown>, signal?: AbortSignal, timeoutMs?: number): Promise<ToolResult> => {
    const result = await op(scene, name, params, { signal, timeoutMs })
    if (isResult(result)) return result
    const { reply } = result
    if (!reply.ok) return fail(reply.error ?? "Blender reported an error.")
    return ok({ scene: result.scene, ...(reply.data as object), changes: reply.diff, saved: reply.saved, ...(reply.note ? { note: reply.note } : {}) })
  }

  server.registerTool("scene_info", {
    title: "Scene info",
    description: "Describe the Blender scene: objects (type, transform, dimensions, materials, mesh size), materials, lights, cameras, collections, frame range, units, render settings and overall bounds. Call it before editing an existing scene and after changes to verify them.",
    inputSchema: { scene: sceneArg },
    annotations: { readOnlyHint: true },
  }, async ({ scene }, extra) => {
    // Looking must not create anything: a scene that was never written is reported, not started (it matters in plan mode, which is read-only).
    try {
      const target = scenePath(scene)
      if (!existsSync(target.path)) return fail(`Scene "${target.name}" does not exist yet: create something in it first (create_primitive, run_python ...).`)
    } catch (error) {
      return fail((error as Error).message)
    }
    const result = await op(scene, "info", {}, { signal: extra.signal })
    if (isResult(result)) return result
    return result.reply.ok ? ok(result.reply.data) : fail(result.reply.error ?? "info failed")
  })

  server.registerTool("run_python", {
    title: "Run Blender Python",
    description:
      "Run Python (bpy) against the scene, then save it. Available names: bpy, bmesh, mathutils (Vector, Matrix, Euler, Quaternion), math, os, json; set a variable `result` to return a value. " +
      "Each call starts with a clean namespace (state lives in the scene, not in variables). If the code raises, the scene is reverted to its last saved state and the traceback is returned. " +
      "Returns stdout, stderr, result and a summary of what changed (objects/materials added, removed, modified). Prefer bpy.data over bpy.ops where possible (no UI context in background mode). " +
      "Runs as the same OS user as the agent's shell: it can read and write any file that shell can, so only use files inside the project. Time-limited (default 60 s, max 300 s): on a timeout Blender is stopped and the scene reverts to its last save.",
    inputSchema: {
      code: z.string().min(1).max(200_000).describe("Python source to execute."),
      scene: sceneArg,
      save: z.boolean().optional().describe("Save the scene after the code ran (default true)."),
      timeout_s: z.number().min(1).max(1800).optional().describe("Time limit in seconds (default 60, capped at 300)."),
    },
    annotations: { destructiveHint: true },
  }, async ({ code, scene, save, timeout_s }, extra) => {
    const result = await op(scene, "exec", { code, save: save ?? true }, { signal: extra.signal, timeoutMs: timeoutFor(timeout_s) })
    if (isResult(result)) return result
    const { reply } = result
    if (!reply.ok) return fail(reply.error ?? "run_python failed")
    const data = reply.data as { stdout: string; stderr: string; result: unknown; error: string | null }
    const body = { scene: result.scene, stdout: data.stdout, stderr: data.stderr, result: data.result, error: data.error, changes: reply.diff, saved: reply.saved, ...(reply.note ? { note: reply.note } : {}) }
    return data.error ? { content: [{ type: "text", text: json(body) }], isError: true } : ok(body)
  })

  server.registerTool("create_primitive", {
    title: "Create primitive",
    description: "Add a mesh primitive with an optional material. `size` is the overall size (cube edge, sphere/cylinder/cone diameter). Units are metres; Z is up. Colours are sRGB.",
    inputSchema: {
      kind: z.enum(["cube", "uv_sphere", "ico_sphere", "cylinder", "cone", "torus", "plane", "monkey", "circle", "grid"]),
      name: z.string().max(64).optional(),
      size: z.number().positive().max(10_000).optional().describe("Overall size, default 2."),
      location: vec3.optional(),
      rotation_degrees: vec3.optional(),
      scale: vec3.optional(),
      color: color.optional().describe("Shortcut for material.base_color."),
      material: materialShape.optional(),
      collection: z.string().max(64).optional(),
      segments: z.number().int().min(3).max(256).optional(),
      subdivisions: z.number().int().min(0).max(8).optional(),
      smooth: z.boolean().optional().describe("Smooth shading (default true for round shapes)."),
      scene: sceneArg,
    },
  }, async ({ scene, ...params }, extra) => mutation(scene, "create_primitive", params, extra.signal))

  server.registerTool("add_light", {
    title: "Add light",
    description: "Add a light (sun, point, spot or area). Sun energy is in W/m2 (default 3); point/spot/area in watts (defaults 1000/1000/500). Use look_at to aim it.",
    inputSchema: {
      kind: z.enum(["sun", "point", "spot", "area"]).optional(),
      name: z.string().max(64).optional(),
      energy: z.number().min(0).max(1_000_000).optional(),
      color: color.optional(),
      size: z.number().positive().max(1000).optional().describe("Light size (area edge / point radius)."),
      location: vec3.optional(),
      look_at: vec3.optional(),
      rotation_degrees: vec3.optional(),
      scene: sceneArg,
    },
  }, async ({ scene, ...params }, extra) => mutation(scene, "add_light", params, extra.signal))

  server.registerTool("set_material", {
    title: "Set material",
    description: "Create or update a Principled BSDF material and assign it to objects. Colours are sRGB.",
    inputSchema: { ...materialShape.shape, objects: z.array(z.string()).max(500).optional().describe("Objects to assign the material to."), scene: sceneArg },
  }, async ({ scene, ...params }, extra) => mutation(scene, "set_material", params, extra.signal))

  server.registerTool("delete_objects", {
    title: "Delete objects",
    description: "Delete objects by name and purge orphaned data.",
    inputSchema: { names: z.array(z.string()).min(1).max(500), scene: sceneArg },
    annotations: { destructiveHint: true },
  }, async ({ scene, ...params }, extra) => mutation(scene, "delete_objects", params, extra.signal))

  server.registerTool("reset_scene", {
    title: "Reset scene",
    description: "Empty the scene completely (everything in it is lost). Requires confirm: true.",
    inputSchema: { confirm: z.literal(true), scene: sceneArg },
    annotations: { destructiveHint: true },
  }, async ({ scene }, extra) => mutation(scene, "reset", {}, extra.signal))

  server.registerTool("set_camera", {
    title: "Set camera",
    description: "Create or move a camera and make it the scene camera. Give location and look_at (or rotation_degrees). Units are metres, Z is up; a camera at (7,-7,5) looking at the origin is a good default view.",
    inputSchema: {
      name: z.string().max(64).optional().describe('Camera object name, default "Camera".'),
      location: vec3.optional(),
      look_at: vec3.optional(),
      rotation_degrees: vec3.optional(),
      lens_mm: z.number().min(4).max(600).optional(),
      orthographic: z.boolean().optional(),
      ortho_scale: z.number().positive().optional(),
      make_active: z.boolean().optional(),
      scene: sceneArg,
    },
  }, async ({ scene, ...params }, extra) => mutation(scene, "set_camera", params, extra.signal))

  server.registerTool("frame_selected", {
    title: "Frame objects",
    description: "Place the camera so the given objects (default: everything) fill the view, seen from an azimuth/elevation. Creates the camera if the scene has none.",
    inputSchema: {
      names: z.array(z.string()).max(500).optional(),
      azimuth_deg: z.number().optional().describe("Horizontal angle around the subject, default 35."),
      elevation_deg: z.number().min(-89).max(89).optional().describe("Angle above the ground, default 25."),
      margin: z.number().min(1).max(5).optional().describe("Extra room around the subject, default 1.15."),
      camera: z.string().max(64).optional(),
      scene: sceneArg,
    },
  }, async ({ scene, ...params }, extra) => mutation(scene, "frame_objects", params, extra.signal))

  server.registerTool("import_model", {
    title: "Import model",
    description: `Import a model file (${["glb", "gltf", "fbx", "obj", "stl", "ply", "usd/usdz"].join(", ")}) into the scene. The path must be inside the project folder.`,
    inputSchema: { path: z.string().min(1).max(4096).describe("Absolute path, or relative to the project folder."), scene: sceneArg },
  }, async ({ scene, path }, extra) => {
    let file: string
    let format: string
    try {
      file = resolveInside([runtime.projectDir, runtime.toolsRoot], path, runtime.projectDir)
      format = importFormatOf(file)
      if (!existsSync(file) || !statSync(file).isFile()) return fail(`No such file: ${file}`)
      if (statSync(file).size > MAX_IMPORT_BYTES) return fail("File is larger than 500 MB.")
    } catch (error) {
      return fail((error as Error).message)
    }
    return mutation(scene, "import_model", { path: file, format }, extra.signal, timeoutFor(undefined, 120_000))
  })

  server.registerTool("export_model", {
    title: "Export model",
    description:
      "Export the scene (or the named objects) as glb (default), gltf, fbx, obj, stl or usd. Without `path` the file goes to <project>/blender/exports/<name>.<ext>; a given path must be inside the project folder. " +
      "A .glb can be opened in Gora's Files viewer (interactive 3D preview).",
    inputSchema: {
      format: z.enum(EXPORT_FORMATS).optional(),
      name: z.string().max(64).optional().describe("File name stem (default: the scene name)."),
      path: z.string().max(4096).optional().describe("Explicit output file inside the project folder."),
      names: z.array(z.string()).max(500).optional().describe("Only these objects."),
      scene: sceneArg,
    },
  }, async ({ scene, format, name, path, names }, extra) => {
    let target
    let file: string
    const fmt = format ?? "glb"
    try {
      target = scenePath(scene)
      if (path) {
        file = resolveInside([runtime.projectDir], path, runtime.projectDir)
        if (!file.toLowerCase().endsWith(`.${fmt}`)) return fail(`The output path must end with .${fmt}.`)
      } else {
        file = join(runtime.blenderDir, "exports", `${safeName(name, target.name)}.${fmt}`)
      }
    } catch (error) {
      return fail((error as Error).message)
    }
    const result = await op(scene, "export_model", { path: file, format: fmt, names }, { signal: extra.signal, timeoutMs: timeoutFor(undefined, 120_000) })
    if (isResult(result)) return result
    return result.reply.ok ? ok({ ...(result.reply.data as object), format: fmt, hint: "Open it from the Files viewer for a 3D preview." }) : fail(result.reply.error ?? "export failed")
  })

  server.registerTool("render_preview", {
    title: "Render preview",
    description:
      "Quick render of the current scene with Cycles on the CPU (low samples + denoise) to a PNG, small by default (640x360, about a second or two). If the scene has no camera, light or world, temporary ones are used for the render only. " +
      `Returns the PNG path and the image itself. ${SHOW_IMAGE_HINT} (EEVEE and Workbench need a GPU and are not available on this server.)`,
    inputSchema: {
      width: z.number().int().min(16).max(1920).optional().describe("Default 640."),
      height: z.number().int().min(16).max(1920).optional().describe("Default 360."),
      samples: z.number().int().min(1).max(256).optional().describe("Default 24."),
      denoise: z.boolean().optional(),
      camera: z.string().max(64).optional().describe("Render through this camera instead of the scene camera."),
      transparent: z.boolean().optional(),
      inline_image: z.boolean().optional().describe("Also return the image in the tool result (default true)."),
      scene: sceneArg,
    },
  }, async ({ scene, inline_image, ...params }, extra) => {
    let target
    try {
      target = scenePath(scene)
    } catch (error) {
      return fail((error as Error).message)
    }
    const previews = join(runtime.blenderDir, "previews")
    ensureBlenderDir(runtime)
    mkdirSync(previews, { recursive: true })
    const file = join(previews, `${target.name}-${new Date().toISOString().replace(/[:.]/g, "-")}.png`)
    let lease
    try {
      lease = await acquireSlot({ dir: runtime.slotsDir, max: runtime.maxConcurrentRenders, timeoutMs: runtime.slotWaitMs ?? 10_000, signal: extra.signal, what: "render slots" })
    } catch (error) {
      return fail(`${(error as Error).message} (Waited ${Math.round((runtime.slotWaitMs ?? 10_000) / 1000)}s; do something else and retry, or use a smaller preview.)`)
    }
    try {
      const result = await op(scene, "render_still", { ...params, path: file }, { signal: extra.signal, timeoutMs: timeoutFor(undefined, 120_000) })
      if (isResult(result)) return result
      if (!result.reply.ok) return fail(result.reply.error ?? "render failed")
      pruneOld(previews, KEEP_PREVIEWS)
      const content: ToolResult["content"] = [{ type: "text", text: json({ ...(result.reply.data as object), scene: result.scene, hint: SHOW_IMAGE_HINT }) }]
      if (inline_image !== false && statSync(file).size <= MAX_INLINE_IMAGE_BYTES) content.push({ type: "image", data: readFileSync(file).toString("base64"), mimeType: "image/png" })
      return { content }
    } finally {
      lease.release()
    }
  })

  server.registerTool("render_final", {
    title: "Render final (background job)",
    description:
      "Start a high-quality Cycles CPU render as a BACKGROUND JOB on a snapshot of the scene and return at once with a job id; poll it with render_job (progress, output files) and stop it with render_job cancel. " +
      "The job runs on its own, outside this chat turn: it keeps going after the turn ends, so you can end the turn, tell the user the job id and where the frames will be, and check it with render_job in this or a later turn. " +
      `Caps: samples <= ${FINAL_LIMITS.maxSamples}, size <= ${FINAL_LIMITS.maxDimension}px, <= ${FINAL_LIMITS.maxFrames} frames, time cap ${FINAL_LIMITS.defaultSeconds}s by default (max ${FINAL_LIMITS.maxSeconds}s). The CPU is shared and slow: use render_preview for iteration and ask before animations. ` +
      `Output goes to <project>/blender/renders/<job>/frames/. ${SHOW_IMAGE_HINT}`,
    inputSchema: {
      samples: z.number().int().min(1).max(FINAL_LIMITS.maxSamples).optional().describe("Default 128."),
      width: z.number().int().min(16).max(FINAL_LIMITS.maxDimension).optional().describe("Default 1920."),
      height: z.number().int().min(16).max(FINAL_LIMITS.maxDimension).optional().describe("Default 1080."),
      format: z.enum(["PNG", "JPEG", "OPEN_EXR"]).optional(),
      denoise: z.boolean().optional(),
      transparent: z.boolean().optional(),
      camera: z.string().max(64).optional(),
      frame: z.number().int().optional().describe("Single frame to render (default: the current frame)."),
      animation: z.boolean().optional().describe("Render a frame range instead of one frame."),
      frame_start: z.number().int().optional(),
      frame_end: z.number().int().optional(),
      max_seconds: z.number().int().min(10).max(FINAL_LIMITS.maxSeconds).optional(),
      wait_seconds: z.number().min(0).max(30).optional().describe("Wait up to this long for a quick job to finish before returning (default 0)."),
      scene: sceneArg,
    },
  }, async ({ scene, wait_seconds, frame_start, frame_end, max_seconds, ...rest }) => {
    let target
    let spec
    try {
      target = scenePath(scene)
      spec = normaliseFinalSpec({ ...rest, frameStart: frame_start, frameEnd: frame_end, maxSeconds: max_seconds })
      // The running process saved after its last change; if none is running yet the file on disk is the scene.
      const live = pool.get(target.path)
      if (live.running) await live.call("save", {}, { timeoutMs: 30_000 })
    } catch (error) {
      return fail(error instanceof PathValidationError || error instanceof RangeError ? error.message : `Could not start the render: ${(error as Error).message}`)
    }
    let record: JobRecord
    try {
      record = jobs.start(target.name, target.path, spec)
    } catch (error) {
      return fail((error as Error).message)
    }
    const deadline = Date.now() + (wait_seconds ?? 0) * 1000
    let latest = jobs.read(record.id) ?? record
    while (Date.now() < deadline && (latest.status === "queued" || latest.status === "running")) {
      await new Promise((resolve) => setTimeout(resolve, 500))
      latest = jobs.read(record.id) ?? latest
    }
    return ok(jobSummary(latest))
  })

  server.registerTool("render_job", {
    title: "Render job status",
    description: "Check, list, tail the log of, or cancel a render_final job.",
    inputSchema: {
      action: z.enum(["status", "cancel", "list", "log"]).optional().describe("Default status."),
      job_id: z.string().max(40).optional(),
      lines: z.number().int().min(1).max(200).optional().describe("Log lines for action=log (default 30)."),
    },
    annotations: { destructiveHint: true },
  }, async ({ action, job_id, lines }) => {
    const act = action ?? "status"
    if (act === "list") return ok({ jobs: jobs.list().slice(0, 30).map(jobSummary) })
    if (!job_id) return fail("job_id is required.")
    const record = act === "cancel" ? jobs.cancel(job_id) : jobs.read(job_id)
    if (!record) return fail(`No job "${job_id}".`)
    if (act === "log") return ok({ ...jobSummary(record), log: jobs.tail(job_id, lines ?? 30) })
    return ok(jobSummary(record))
  })

  server.registerTool("list_outputs", {
    title: "List outputs",
    description: "List the scenes, previews, exports and renders in <project>/blender with absolute paths, sizes and ages.",
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, async () => ok(listOutputs(runtime)))

  server.registerTool("clean_outputs", {
    title: "Clean outputs",
    description: "Delete previews, exports or render folders older than a given age (never scenes, never a running job). Only touches <project>/blender.",
    inputSchema: {
      what: z.enum(["previews", "exports", "renders"]),
      older_than_hours: z.number().min(0).max(24 * 365).optional().describe("Default 24; 0 deletes everything of that kind."),
    },
    annotations: { destructiveHint: true },
  }, async ({ what, older_than_hours }) => {
    const ageMs = (older_than_hours ?? 24) * 3_600_000
    if (what === "renders") return ok({ removed: jobs.prune(ageMs).length })
    const dir = join(runtime.blenderDir, what)
    let removed = 0
    if (existsSync(dir)) {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name)
        if (Date.now() - statSync(full).mtimeMs >= ageMs) { rmSync(full, { recursive: true, force: true }); removed += 1 }
      }
    }
    return ok({ removed, folder: dir })
  })

  return {
    server,
    pool,
    jobs,
    async close() {
      jobs.killAll()
      await pool.closeAll()
    },
  }
}

export function jobSummary(record: JobRecord) {
  return {
    job_id: record.id,
    scene: record.scene,
    status: record.status,
    progress: Math.round(record.progress * 100),
    frame: record.frame,
    sample: record.sample,
    frames: record.frames,
    settings: { samples: record.spec.samples, width: record.spec.width, height: record.spec.height, format: record.spec.format, max_seconds: record.spec.maxSeconds },
    files: record.files,
    output_folder: record.outDir,
    error: record.error,
    elapsed_s: record.startedAt ? Math.round(((record.finishedAt ?? Date.now()) - record.startedAt) / 1000) : undefined,
    hint: record.status === "done" ? SHOW_IMAGE_HINT : undefined,
  }
}

/** Keep the newest `keep` files of a folder, delete the rest. */
export function pruneOld(dir: string, keep: number): void {
  try {
    const files = readdirSync(dir).map((name) => ({ name, mtime: statSync(join(dir, name)).mtimeMs })).sort((a, b) => b.mtime - a.mtime)
    for (const file of files.slice(keep)) rmSync(join(dir, file.name), { force: true, recursive: true })
  } catch {
    // Best effort: a failed prune never fails a render.
  }
}

export function listOutputs(runtime: BlenderRuntime) {
  const entries = (dir: string, filter: (name: string) => boolean) => {
    if (!existsSync(dir)) return []
    return readdirSync(dir).filter(filter).map((name) => {
      const full = join(dir, name)
      const stat = statSync(full)
      return { path: full, bytes: stat.isDirectory() ? undefined : stat.size, age_minutes: Math.round((Date.now() - stat.mtimeMs) / 60_000) }
    }).sort((a, b) => a.age_minutes - b.age_minutes).slice(0, 200)
  }
  return {
    folder: runtime.blenderDir,
    scenes: entries(runtime.blenderDir, (name) => name.endsWith(".blend")),
    previews: entries(join(runtime.blenderDir, "previews"), () => true),
    exports: entries(join(runtime.blenderDir, "exports"), () => true),
    renders: entries(join(runtime.blenderDir, "renders"), () => true),
  }
}
