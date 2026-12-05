#!/usr/bin/env node
// A stand-in for `blender-mcp.cjs --run-job <id>`: reports its pid, "renders" for runnerMs, writes the result.
// Knobs in <project>/blender/.fake.json: { "runnerMs": n }.
const fs = require("node:fs")
const path = require("node:path")
const id = process.argv[process.argv.indexOf("--run-job") + 1]
const blenderDir = path.join(process.cwd(), "blender")
const file = path.join(blenderDir, "jobs", `${id}.json`)
let knobs = {}
try { knobs = JSON.parse(fs.readFileSync(path.join(blenderDir, ".fake.json"), "utf8")) } catch {}
const write = (patch) => {
  const record = { ...JSON.parse(fs.readFileSync(file, "utf8")), ...patch }
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(record))
  fs.renameSync(`${file}.tmp`, file)
  return record
}
write({ runnerPid: process.pid, status: "running", startedAt: Date.now() })
setTimeout(() => {
  const record = JSON.parse(fs.readFileSync(file, "utf8"))
  fs.mkdirSync(path.join(record.outDir, "frames"), { recursive: true })
  fs.writeFileSync(path.join(record.outDir, "frames", "frame_0001.png"), "png")
  write({ status: "done", progress: 1, files: [path.join(record.outDir, "frames", "frame_0001.png")], finishedAt: Date.now() })
  process.exit(0)
}, knobs.runnerMs ?? 300)
