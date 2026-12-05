/**
 * macOS checks of a downloaded Gora.app before it may replace the running one.
 * The release key vouches for the archive; this also proves the bundle is intact and
 * signed by the same identity as the running app (same designated requirement,
 * identifier and Team ID), so a swapped-in bundle from another signer is refused.
 */
export type Exec = (file: string, args: string[]) => Promise<{ stdout: string; stderr: string }>

export function parseDesignatedRequirement(output: string): string | null {
  const line = output.split("\n").find((l) => l.startsWith("designated => "))
  return line ? line.slice("designated => ".length).trim() : null
}

export function parseCodesignField(output: string, field: "Identifier" | "TeamIdentifier"): string | null {
  const line = output.split("\n").find((l) => l.startsWith(`${field}=`))
  if (!line) return null
  const value = line.slice(field.length + 1).trim()
  return value === "not set" ? "" : value
}

async function codesignInfo(exec: Exec, app: string) {
  // codesign writes its report to stderr.
  const info = await exec("/usr/bin/codesign", ["-dv", "--verbose=4", app])
  const req = await exec("/usr/bin/codesign", ["-d", "-r-", app])
  const text = `${info.stdout}\n${info.stderr}`
  return {
    identifier: parseCodesignField(text, "Identifier"),
    team: parseCodesignField(text, "TeamIdentifier"),
    designated: parseDesignatedRequirement(`${req.stdout}\n${req.stderr}`),
  }
}

export type MacVerdict = { ok: true } | { ok: false; reason: string }

export async function verifyMacBundle(exec: Exec, runningApp: string, newApp: string): Promise<MacVerdict> {
  try {
    await exec("/usr/bin/codesign", ["--verify", "--deep", "--strict", newApp])
  } catch (error) {
    return { ok: false, reason: `codesign verify failed: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}` }
  }
  let running: Awaited<ReturnType<typeof codesignInfo>>
  let candidate: Awaited<ReturnType<typeof codesignInfo>>
  try {
    running = await codesignInfo(exec, runningApp)
    candidate = await codesignInfo(exec, newApp)
  } catch (error) {
    return { ok: false, reason: `codesign inspection failed: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}` }
  }
  // An ad-hoc signed app has a cdhash-based requirement that changes with every build: nothing could ever match it.
  if (running.designated && /^cdhash\b/.test(running.designated)) return { ok: false, reason: "the running app is ad-hoc signed (its designated requirement is a cdhash); updates need a stable signing identity" }
  if (!candidate.identifier || candidate.identifier !== running.identifier) return { ok: false, reason: "bundle identifier differs from the running app" }
  if ((candidate.team ?? "") !== (running.team ?? "")) return { ok: false, reason: "Team ID differs from the running app" }
  if (!candidate.designated || candidate.designated !== running.designated) return { ok: false, reason: "designated requirement differs from the running app" }
  return { ok: true }
}

/** `/Applications/Gora.app` from `/Applications/Gora.app/Contents/MacOS/Gora`; null when not inside a .app. */
export function macAppFromExecPath(execPath: string): string | null {
  const match = /^(.*\.app)\/Contents\/MacOS\/[^/]+$/.exec(execPath)
  return match ? match[1]! : null
}
