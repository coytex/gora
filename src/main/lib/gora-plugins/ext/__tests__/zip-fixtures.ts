/** Archives for the tests: built in memory with JSZip, some of them hostile on purpose. */
import { readFileSync } from "node:fs"
import { join } from "node:path"
import JSZip from "jszip"

export const JUICE_ZIP = readFileSync(join(__dirname, "fixtures", "juice-plugin.zip"))

export async function zipOf(files: Record<string, string | Buffer>, options: { unix?: Record<string, number>; compression?: "DEFLATE" | "STORE" } = {}): Promise<Buffer> {
  const zip = new JSZip()
  for (const [name, content] of Object.entries(files)) zip.file(name, content, { createFolders: false, ...(options.unix?.[name] ? { unixPermissions: options.unix[name] } : {}) })
  return zip.generateAsync({ type: "nodebuffer", platform: options.unix ? "UNIX" : "DOS", compression: options.compression ?? "DEFLATE", compressionOptions: { level: 9 } })
}

/** The files of the official archive, by path. */
export async function juiceFiles(): Promise<Record<string, Buffer>> {
  const zip = await JSZip.loadAsync(JUICE_ZIP)
  const out: Record<string, Buffer> = {}
  // the official archive keeps everything in one top folder, `juice/`
  for (const [name, entry] of Object.entries(zip.files)) if (!entry.dir) out[name.replace(/^juice\//, "")] = await entry.async("nodebuffer")
  return out
}

export const SKILL = (name: string, description = "Does a thing") => `---\nname: ${name}\ndescription: ${description}\n---\n# ${name}\nBody of ${name}.\n`

/** The smallest valid plugin in the Claude layout. */
export const claudePlugin = (name = "demo", extra: Record<string, string | Buffer> = {}, servers: Record<string, unknown> = { demo: { type: "http", url: "https://mcp.example.com/mcp" } }): Record<string, string | Buffer> => ({
  ".claude-plugin/plugin.json": JSON.stringify({ name, version: "1.2.3", description: `The ${name} plugin` }),
  ".mcp.json": JSON.stringify({ mcpServers: servers }),
  [`skills/${name}/SKILL.md`]: SKILL(name),
  ...extra,
})
