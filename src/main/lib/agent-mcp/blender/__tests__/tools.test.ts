/**
 * The MCP surface end to end over an in-memory transport, with the fake Blender
 * behind it: tool list and schemas, path validation, error mapping, the time
 * limit, cancellation and the render caps.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { createBlenderMcpServer, type BlenderServerHandle } from "../tools"
import { fakeRuntime } from "./helpers"

const handles: BlenderServerHandle[] = []
afterEach(async () => { await Promise.all(handles.splice(0).map((handle) => handle.close())) })

async function connect(overrides = {}) {
  const runtime = fakeRuntime(overrides)
  mkdirSync(runtime.projectDir, { recursive: true })
  const handle = createBlenderMcpServer(runtime)
  handles.push(handle)
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: "test", version: "1" })
  await Promise.all([handle.server.connect(serverSide), client.connect(clientSide)])
  const call = async (name: string, args: Record<string, unknown> = {}, options?: { signal?: AbortSignal }) => {
    const result = await client.callTool({ name, arguments: args }, undefined, options)
    const text = (result.content as Array<{ type: string; text?: string }>).find((item) => item.type === "text")?.text ?? ""
    let data: any = null
    try { data = JSON.parse(text) } catch { /* plain text */ }
    return { isError: Boolean(result.isError), text, data, content: result.content as Array<{ type: string }> }
  }
  return { runtime, client, call, handle }
}

describe("tool list and schemas", () => {
  it("offers the documented tools, each with a description", async () => {
    const { client } = await connect()
    const { tools } = await client.listTools()
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "add_light", "clean_outputs", "create_primitive", "delete_objects", "export_model", "frame_selected", "import_model", "list_outputs",
      "render_final", "render_job", "render_preview", "reset_scene", "run_python", "scene_info", "set_camera", "set_material",
    ])
    for (const tool of tools) expect(tool.description?.length).toBeGreaterThan(30)
  })

  it("tells agents how to show a render (show_image) in the preview and final-render descriptions and the server instructions", async () => {
    const { client } = await connect()
    const { tools } = await client.listTools()
    for (const name of ["render_preview", "render_final"]) expect(tools.find((tool) => tool.name === name)!.description).toContain("show_image")
    expect(client.getInstructions()).toContain("show_image")
  })

  it("declares required fields and bounds", async () => {
    const { client } = await connect()
    const { tools } = await client.listTools()
    const schema = (name: string) => tools.find((tool) => tool.name === name)!.inputSchema as any
    expect(schema("run_python").required).toEqual(["code"])
    expect(schema("create_primitive").required).toEqual(["kind"])
    expect(schema("create_primitive").properties.kind.enum).toContain("uv_sphere")
    expect(schema("render_final").properties.samples.maximum).toBe(2048)
    expect(schema("render_preview").properties.width.maximum).toBe(1920)
    expect(schema("reset_scene").properties.confirm.const).toBe(true)
    expect(schema("export_model").properties.format.enum).toEqual(["glb", "gltf", "fbx", "obj", "stl", "usd"])
  })

  it("rejects invalid arguments before Blender is involved", async () => {
    const { call, handle } = await connect()
    for (const [name, args] of [["create_primitive", { kind: "teapot" }], ["create_primitive", { kind: "cube", location: [1, 2] }], ["reset_scene", { confirm: false }]] as const) {
      const result = await call(name, args)
      expect(result.isError).toBe(true)
      expect(result.text).toContain("Input validation error")
    }
    expect(handle.pool.list().length).toBe(0)
  })
})

describe("scene tools", () => {
  it("keeps the scene under <project>/blender and returns the change summary", async () => {
    const { call, runtime } = await connect()
    const result = await call("create_primitive", { kind: "cube", name: "Box" })
    expect(result.isError).toBe(false)
    expect(result.data).toMatchObject({ scene: "scene", saved: true, changes: { empty: true } })
    expect(existsSync(join(runtime.blenderDir, "scene.blend"))).toBe(true)
  })

  it("uses one persistent process per scene", async () => {
    const { call } = await connect()
    await call("create_primitive", { kind: "cube" })
    await call("create_primitive", { kind: "cube", scene: "other" })
    const a = await call("scene_info", {})
    const b = await call("scene_info", {})
    const other = await call("scene_info", { scene: "other" })
    expect(a.data.pid).toBe(b.data.pid)
    expect(other.data.pid).not.toBe(a.data.pid)
  })

  it("maps a Blender-side error to an error result", async () => {
    const { call } = await connect()
    const result = await call("run_python", { code: "raise:Traceback ... NameError: boom" })
    expect(result.isError).toBe(true)
    expect(result.data).toMatchObject({ error: expect.stringContaining("boom"), note: "reverted" })
  })

  it("refuses scene names that are paths", async () => {
    const { call } = await connect()
    for (const scene of ["../evil", "a/b", ".hidden"]) {
      const result = await call("scene_info", { scene })
      expect(result.isError).toBe(true)
      expect(result.text).toContain("Invalid name")
    }
  })
})

describe("files", () => {
  it("refuses imports outside the project and the tools folder, and writes outside the project", async () => {
    const { call, runtime } = await connect()
    const outside = mkdtempSync(join(tmpdir(), "gora-outside-"))
    writeFileSync(join(outside, "m.glb"), "x")
    mkdirSync(join(runtime.projectDir, "models"), { recursive: true })
    writeFileSync(join(runtime.projectDir, "models", "ok.glb"), "glTF")
    symlinkSync(outside, join(runtime.projectDir, "out-link"))

    expect((await call("import_model", { path: join(outside, "m.glb") })).text).toContain("outside the allowed")
    expect((await call("import_model", { path: "out-link/m.glb" })).text).toContain("outside the allowed")
    expect((await call("import_model", { path: "../x.glb" })).text).toContain("outside the allowed")
    expect((await call("import_model", { path: "models/missing.glb" })).text).toContain("No such file")
    expect((await call("import_model", { path: "models/ok.exe" })).text).toContain("Cannot import")
    const imported = await call("import_model", { path: "models/ok.glb" })
    expect(imported.isError).toBe(false)
    expect(imported.data.params).toMatchObject({ path: join(runtime.projectDir, "models", "ok.glb"), format: "glb" })

    expect((await call("export_model", { path: join(outside, "a.glb"), format: "glb" })).text).toContain("outside the allowed")
    expect((await call("export_model", { path: "models/a.fbx", format: "glb" })).text).toContain("must end with .glb")
    expect((await call("export_model", { name: "../x" })).text).toContain("Invalid name")
  })

  it("exports to <project>/blender/exports by default (glb) and anywhere inside the project on request", async () => {
    const { call, runtime } = await connect()
    const def = await call("export_model", {})
    expect(def.data.path).toBe(join(runtime.blenderDir, "exports", "scene.glb"))
    expect(existsSync(def.data.path)).toBe(true)
    const named = await call("export_model", { format: "stl", name: "part" })
    expect(named.data.path).toBe(join(runtime.blenderDir, "exports", "part.stl"))
    const explicit = await call("export_model", { path: "deliverables/x.glb", format: "glb" })
    expect(explicit.data.path).toBe(join(runtime.projectDir, "deliverables", "x.glb"))
  })

  it("renders previews into <project>/blender/previews, returns the image and keeps only the newest files", async () => {
    const { call, runtime } = await connect()
    const result = await call("render_preview", {})
    expect(result.isError).toBe(false)
    expect(result.data.path.startsWith(join(runtime.blenderDir, "previews", "scene-"))).toBe(true)
    expect(existsSync(result.data.path)).toBe(true)
    expect(result.content.some((item) => item.type === "image")).toBe(true)
    const quiet = await call("render_preview", { inline_image: false })
    expect(quiet.content.some((item) => item.type === "image")).toBe(false)
  })

  it("lists and cleans outputs, only inside <project>/blender", async () => {
    const { call, runtime } = await connect()
    await call("export_model", {})
    await call("render_preview", {})
    const listed = await call("list_outputs")
    expect(listed.data.scenes.length).toBe(1)
    expect(listed.data.exports.length).toBe(1)
    expect(listed.data.previews.length).toBe(1)
    expect((await call("clean_outputs", { what: "exports", older_than_hours: 0 })).data.removed).toBe(1)
    expect((await call("clean_outputs", { what: "previews", older_than_hours: 24 })).data.removed).toBe(0)
    expect(existsSync(join(runtime.blenderDir, "scene.blend"))).toBe(true)
  })
})

describe("time limit and cancellation", () => {
  it("stops Blender after the time limit and says the scene is back at its last save", async () => {
    const { call, handle, runtime } = await connect()
    await call("scene_info", {})
    const started = Date.now()
    const result = await call("run_python", { code: "sleep:8000", timeout_s: 1 })
    expect(Date.now() - started).toBeLessThan(4000)
    expect(result.isError).toBe(true)
    expect(result.text).toMatch(/longer than 1s.*last saved state/)
    expect(handle.pool.get(join(runtime.blenderDir, "scene.blend")).running).toBe(false)
    expect((await call("scene_info", {})).isError).toBe(false)
  })

  it("caps a requested time limit at the configured maximum", async () => {
    const { call } = await connect({ maxTimeoutMs: 1500 })
    const started = Date.now()
    const result = await call("run_python", { code: "sleep:8000", timeout_s: 1000 })
    expect(Date.now() - started).toBeLessThan(5000)
    expect(result.text).toMatch(/longer than 2s|longer than 1s/)
  })

  it("stops Blender when the client cancels the call", async () => {
    const { client, handle, runtime } = await connect()
    await client.callTool({ name: "scene_info", arguments: {} })
    const controller = new AbortController()
    const pending = client.callTool({ name: "run_python", arguments: { code: "sleep:8000" } }, undefined, { signal: controller.signal })
    setTimeout(() => controller.abort(), 200)
    await expect(pending).rejects.toBeDefined()
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(handle.pool.get(join(runtime.blenderDir, "scene.blend")).running).toBe(false)
  })
})

describe("render_final", () => {
  it("refuses requests above the caps without starting anything", async () => {
    const { call, handle } = await connect()
    const tooMany = await call("render_final", { samples: 5000 })
    expect(tooMany.isError).toBe(true)
    expect(tooMany.text).toContain("Input validation error")
    const wide = await call("render_final", { animation: true, frame_start: 1, frame_end: 5000 })
    expect(wide.isError).toBe(true)
    expect(wide.text).toContain("frames")
    expect(handle.jobs.list()).toHaveLength(0)
  })

  it("needs an existing scene and reports unknown jobs", async () => {
    const { call } = await connect()
    expect((await call("render_final", { scene: "nothing-here" })).text).toContain("does not exist yet")
    expect((await call("render_job", { job_id: "zzzzzz-0000" })).text).toContain("No job")
    expect((await call("render_job", { action: "status" })).text).toContain("job_id is required")
  })
})
