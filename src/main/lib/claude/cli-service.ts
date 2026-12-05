/**
 * The real wiring of the Claude Code version manager: the profile's kv for
 * state, the release bucket, the SDK probe, and the credential service's
 * change notice (every window refreshes its model lists). Importing this file
 * also registers the state reader the executable resolver uses.
 */
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { isClaudeCodeVersion } from "../../../shared/claude-code"
import { getRuntime } from "../../runtime"
import { kv } from "../db/kv"
import { getProviderCredentialService } from "../provider-credentials"
import {
  CLAUDE_CODE_LATEST_KEY,
  CLAUDE_CODE_STATE_KEY,
  normalizeClaudeCodeState,
  registerClaudeCodeStateReader,
  type ClaudeCodeState,
} from "./cli-active"
import { downloadClaudeCode, fetchLatestClaudeCodeVersion } from "./cli-dist"
import { createClaudeCodeManager, type ClaudeCodeManager } from "./cli-manager"
import { probeClaudeBinary } from "./cli-probe"
import { getBundledClaudeBinaryPath, getImageClaudeBinaryPath } from "./env"

export function claudeCodeRoot(): string {
  return join(getRuntime().host.paths.profileRoot, "claude-code")
}

function readState(): ClaudeCodeState {
  return normalizeClaudeCodeState(kv.getJson(CLAUDE_CODE_STATE_KEY))
}

registerClaudeCodeStateReader(readState)

/** The number the build wrote next to its binary (`VERSION`, first line). */
function imageVersion(): string | null {
  try {
    const first = readFileSync(join(dirname(getImageClaudeBinaryPath()), "VERSION"), "utf8").split("\n")[0]?.trim()
    return isClaudeCodeVersion(first) ? first : null
  } catch {
    return null
  }
}

let manager: ClaudeCodeManager | null = null

export function getClaudeCodeManager(): ClaudeCodeManager {
  manager ??= createClaudeCodeManager({
    root: claudeCodeRoot(),
    imageBinary: () => {
      const path = getImageClaudeBinaryPath()
      return existsSync(path) ? path : getBundledClaudeBinaryPath()
    },
    imageVersion,
    readState,
    writeState: (state) => kv.setJson(CLAUDE_CODE_STATE_KEY, state),
    readLatest: () => {
      const stored = kv.getJson<{ version?: unknown; checkedAt?: unknown }>(CLAUDE_CODE_LATEST_KEY)
      return stored && isClaudeCodeVersion(stored.version) && typeof stored.checkedAt === "number" ? { version: stored.version, checkedAt: stored.checkedAt } : null
    },
    writeLatest: (latest) => kv.setJson(CLAUDE_CODE_LATEST_KEY, latest),
    fetchLatest: () => fetchLatestClaudeCodeVersion(),
    download: (version, destDir) => downloadClaudeCode({ version, destDir }),
    probe: probeClaudeBinary,
    onActivated: () => getProviderCredentialService().notifyExternalChange(),
    now: () => Date.now(),
  })
  return manager
}
