/** Evidence an agent reports is checked on disk: the file must be inside the root and the line must exist. */
import { readFile, realpath } from "node:fs/promises"
import { isAbsolute, join, sep } from "node:path"
import type { Evidence } from "../../../shared/structure"

export interface EvidenceFs {
  realpath(p: string): Promise<string>
  readFile(p: string): Promise<string>
}

const nodeEvidenceFs: EvidenceFs = { realpath: (p) => realpath(p), readFile: (p) => readFile(p, "utf8") }
const MAX_BYTES = 8_000_000

export async function verifyEvidence(root: string, evidence: Evidence[], fs: EvidenceFs = nodeEvidenceFs): Promise<{ ok: Evidence[]; dropped: string[] }> {
  const ok: Evidence[] = []
  const dropped: string[] = []
  let realRoot: string
  try {
    realRoot = await fs.realpath(root)
  } catch {
    return { ok, dropped: evidence.map((e) => `${e.file}:${e.line}: the project folder is not readable`) }
  }
  for (const e of evidence) {
    const label = `${e.file}:${e.line}`
    const file = e.file.replace(/\\/g, "/")
    if (isAbsolute(file) || /^[a-zA-Z]:/.test(file)) { dropped.push(`${label}: absolute paths are not accepted, use a path relative to the project`); continue }
    if (file.split("/").includes("..")) { dropped.push(`${label}: the path leaves the project folder`); continue }
    if (/(^|\/)(\.env[^/]*|\.npmrc|id_[a-z0-9]+|[^/]*\.(pem|key|p12|pfx))$/i.test(file)) { dropped.push(`${label}: secret-like files are not accepted as evidence`); continue }
    let real: string
    try {
      real = await fs.realpath(join(realRoot, file))
    } catch {
      dropped.push(`${label}: file does not exist`)
      continue
    }
    if (real !== realRoot && !real.startsWith(realRoot + sep)) { dropped.push(`${label}: the file is outside the project folder`); continue }
    let text: string
    try {
      text = await fs.readFile(real)
    } catch {
      dropped.push(`${label}: file cannot be read`)
      continue
    }
    if (text.length > MAX_BYTES) { dropped.push(`${label}: file is too large to check`); continue }
    const lines = text.endsWith("\n") ? text.split("\n").length - 1 : text.split("\n").length
    if (e.line > lines) { dropped.push(`${label}: the file has only ${lines} lines`); continue }
    ok.push({ ...e, file })
  }
  return { ok, dropped }
}
