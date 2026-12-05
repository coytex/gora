#!/usr/bin/env node
// A stand-in for `blender -b ... --python bridge.py`: speaks the bridge protocol
// (line JSON on stdin, sentinel-prefixed JSON on stdout) without Blender.
const fs = require("node:fs")
const path = require("node:path")
const SENT = "\u001eGORA "
const scene = process.env.GORA_BLENDER_SCENE || ""
// Test knobs live in <scene folder>/.fake.json: { "log": file, "neverReady": true }.
let knobs = {}
try { knobs = JSON.parse(fs.readFileSync(path.join(path.dirname(scene), ".fake.json"), "utf8")) } catch {}
const log = knobs.log
if (log) fs.appendFileSync(log, `start ${process.pid} args=${process.argv.slice(2).join(" ")} lib=${process.env.LD_LIBRARY_PATH || ""} user=${process.env.BLENDER_USER_RESOURCES || ""}\n`)
// Job mode (`--python .../job-<hash>.py`): one render, then exit. Knobs: <blender folder>/.fake.json { "jobMs": n, "jobFail": true }.
const JOB = process.argv.some((arg) => /[\\/]job-[0-9a-f]+\.py$/.test(arg))
if (JOB) {
  let job = {}
  try { job = JSON.parse(fs.readFileSync(path.join(path.dirname(scene), "..", "..", ".fake.json"), "utf8")) } catch {}
  const spec = JSON.parse(process.env.GORA_BLENDER_JOB)
  fs.mkdirSync(spec.out_dir, { recursive: true })
  process.stdout.write("Fra:1 Mem:1M | Sample 32/128\n")
  setTimeout(() => {
    if (job.jobFail) process.exit(2)
    fs.writeFileSync(path.join(spec.out_dir, "frame_0001.png"), "png")
    process.stdout.write("GORA_JOB_DONE\n")
    process.exit(0)
  }, job.jobMs ?? 50)
} else if (knobs.neverReady) setInterval(() => {}, 1000)
else {
  if (scene && !fs.existsSync(scene)) { fs.mkdirSync(path.dirname(scene), { recursive: true }); fs.writeFileSync(scene, "BLENDER-FAKE") }
  process.stdout.write(`noise line from blender\n${SENT}${JSON.stringify({ ready: true, blender: "fake", scene })}\n`)
  let buffer = ""
  process.stdin.setEncoding("utf8")
  process.stdin.on("data", (chunk) => {
    buffer += chunk
    let i
    while ((i = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, i); buffer = buffer.slice(i + 1)
      if (line.trim()) handle(JSON.parse(line))
    }
  })
  process.stdin.on("end", () => process.exit(0))
}
function send(obj) { process.stdout.write(`${SENT}${JSON.stringify(obj)}\n`) }
function handle(req) {
  const p = req.params || {}
  if (req.op === "quit") { send({ id: req.id, ok: true, data: { bye: true } }); process.exit(0) }
  if (req.op === "crash") process.exit(3)
  if (req.op === "exec") {
    const m = /^sleep:(\d+)/.exec(p.code || "")
    if (m) return setTimeout(() => send({ id: req.id, ok: true, data: { stdout: "", stderr: "", result: null, error: null }, diff: { empty: true }, saved: true }), Number(m[1]))
    if ((p.code || "").startsWith("raise:")) return send({ id: req.id, ok: true, data: { stdout: "", stderr: "", result: null, error: p.code.slice(6) }, diff: { empty: true }, saved: false, note: "reverted" })
    return send({ id: req.id, ok: true, data: { stdout: "out", stderr: "", result: 42, error: null }, diff: { empty: true }, saved: p.save !== false })
  }
  if (req.op === "render_still" || req.op === "export_model") {
    fs.mkdirSync(path.dirname(p.path), { recursive: true })
    fs.writeFileSync(p.path, req.op === "render_still" ? Buffer.from("89504e470d0a1a0a", "hex") : "glTF")
    return send({ id: req.id, ok: true, data: { path: p.path, bytes: 8 } })
  }
  if (req.op === "fail") return send({ id: req.id, ok: false, error: "ValueError: nope" })
  send({ id: req.id, ok: true, data: { op: req.op, params: p, pid: process.pid }, diff: { empty: true, objects_added: [] }, saved: true })
}
