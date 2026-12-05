/**
 * The short check of the "on this computer" path (design section 8): free disk space, git, and that the
 * bundled tools start. It never blocks; the screen says what may not work. Probes are injected, so the rule
 * is tested without a disk or a process.
 */
import { diskStatus, worstStatus, type LocalCheckItem, type LocalCheckResult } from "../shared/onboarding"

export interface LocalCheckProbes {
  /** Free bytes on the volume of the profile folder; null when unknown. */
  freeDiskBytes(): Promise<number | null>
  /** `git --version` output, or null when git does not run. */
  gitVersion(): Promise<string | null>
  /** The bundled agent tool's `--version` output, or null when it does not start. */
  toolsVersion(): Promise<string | null>
}

async function safe<T>(probe: () => Promise<T>, fallback: T): Promise<T> {
  try { return await probe() } catch { return fallback }
}

export async function runLocalCheck(probes: LocalCheckProbes): Promise<LocalCheckResult> {
  const [free, git, tools] = await Promise.all([
    safe(probes.freeDiskBytes, null),
    safe(probes.gitVersion, null),
    safe(probes.toolsVersion, null),
  ])
  const items: LocalCheckItem[] = [
    diskStatus(free),
    // Without git projects still work; worktrees and diffs do not, so this is a warning.
    { id: "git", status: git ? "ok" : "warn", detail: git },
    // The bundled tools are what agents run on: a failure here is the one that matters.
    { id: "tools", status: tools ? "ok" : "fail", detail: tools },
  ]
  return { items, status: worstStatus(items) }
}
