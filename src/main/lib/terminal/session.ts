import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as pty from "node-pty"
import { DataBatcher, IMMEDIATE_MAX_CHARS } from "./data-batcher"
import { buildTerminalEnv, FALLBACK_SHELL, getDefaultShell } from "./env"
import { windowsShellCandidates } from "./windows-shell"
import { ScrollbackBuffer } from "./scrollback"
import type { InternalCreateSessionParams, TerminalSession } from "./types"

const DEFAULT_COLS = 80
const DEFAULT_ROWS = 24

function getShellArgs(shell: string): string[] {
	if (shell.includes("zsh")) {
		return ["-l"]
	}
	if (shell.includes("bash")) {
		return []
	}
	return []
}

/**
 * Validate and resolve cwd path (Windows compatibility)
 * Falls back to home directory if path doesn't exist
 */
function validateAndResolveCwd(cwd: string): string {
	if (!fs.existsSync(cwd)) {
		const homeDir = os.homedir()
		console.warn(`[Terminal] CWD does not exist: ${cwd}, using home directory: ${homeDir}`)
		return homeDir
	}

	try {
		const stat = fs.statSync(cwd)
		if (!stat.isDirectory()) {
			const homeDir = os.homedir()
			console.warn(`[Terminal] CWD is not a directory: ${cwd}, using home directory: ${homeDir}`)
			return homeDir
		}
	} catch {
		const homeDir = os.homedir()
		console.warn(`[Terminal] Error checking CWD: ${cwd}, using home directory: ${homeDir}`)
		return homeDir
	}

	try {
		return path.resolve(cwd)
	} catch {
		const homeDir = os.homedir()
		console.warn(`[Terminal] Error resolving CWD: ${cwd}, using home directory: ${homeDir}`)
		return homeDir
	}
}

/**
 * Resolve shell path for Windows
 * Tries to find shell in common Windows locations
 */
function resolveShellPath(shell: string): string {
	if (os.platform() !== "win32") return shell

	// If shell already has a path, use it as-is
	if (shell.includes("\\") || shell.includes("/")) return shell

	// Try common Windows shell locations
	// PowerShell first (pwsh when installed), cmd.exe last
	const commonPaths = windowsShellCandidates(process.env)

	for (const shellPath of commonPaths) {
		if (fs.existsSync(shellPath)) {
			return shellPath
		}
	}

	// Return as-is, let node-pty handle PATH resolution
	return shell
}

function spawnPty(params: {
	shell: string
	cols: number
	rows: number
	cwd: string
	env: Record<string, string>
}): pty.IPty {
	const { shell, cols, rows, cwd, env } = params
	const shellArgs = getShellArgs(shell)
	const resolvedCwd = validateAndResolveCwd(cwd)
	const resolvedShell = resolveShellPath(shell)

	try {
		return pty.spawn(resolvedShell, shellArgs, {
			name: "xterm-256color",
			cols,
			rows,
			cwd: resolvedCwd,
			env,
		})
	} catch (error) {
		console.error(`[Terminal] Failed to spawn PTY with ${resolvedShell}:`, error)
		// Try with fallback shell
		console.log(`[Terminal] Retrying with fallback shell: ${FALLBACK_SHELL}`)
		return pty.spawn(FALLBACK_SHELL, [], {
			name: "xterm-256color",
			cols,
			rows,
			cwd: resolvedCwd,
			env,
		})
	}
}

export async function createSession(
	params: InternalCreateSessionParams,
	onData: (paneId: string, data: string, end: number) => void,
): Promise<TerminalSession> {
	const {
		paneId,
		tabId,
		workspaceId,
		workspaceName,
		workspacePath,
		rootPath,
		cwd,
		cols,
		rows,
		useFallbackShell = false,
	} = params

	const shell = useFallbackShell ? FALLBACK_SHELL : getDefaultShell()
	const workingDir = validateAndResolveCwd(cwd || os.homedir())
	const terminalCols = cols || DEFAULT_COLS
	const terminalRows = rows || DEFAULT_ROWS

	const env = buildTerminalEnv({
		shell,
		paneId,
		tabId,
		workspaceId,
		workspaceName,
		workspacePath,
		rootPath,
	})

	// Merge caller-provided env (e.g. OpenRouter routing for CLI engines).
	// Injected at spawn so secrets never appear in the terminal scrollback.
	if (params.env) {
		for (const [k, v] of Object.entries(params.env)) {
			env[k] = v
		}
	}

	const ptyProcess = spawnPty({
		shell,
		cols: terminalCols,
		rows: terminalRows,
		cwd: workingDir,
		env,
	})

	const scrollback = new ScrollbackBuffer()
	const session: TerminalSession = {
		pty: ptyProcess,
		paneId,
		workspaceId: workspaceId || "",
		scopeKey: params.scopeKey || workspaceId || "",
		cwd: workingDir,
		cols: terminalCols,
		rows: terminalRows,
		lastActive: Date.now(),
		isAlive: true,
		shell,
		startTime: Date.now(),
		usedFallback: useFallbackShell,
		scrollback,
		pauseTokens: new Set(),
	}

	// One node-pty read is not one frame: batch bursts (16 ms / 200 KB), let a lone key echo through at once.
	const batcher = new DataBatcher(
		(chunk) => onData(paneId, chunk, scrollback.append(chunk)),
		{ immediateBelow: IMMEDIATE_MAX_CHARS },
	)
	ptyProcess.onData((data) => batcher.write(data))
	// Registered before the manager's exit handler, so the tail of the output goes out before "exit".
	ptyProcess.onExit(() => batcher.dispose())

	return session
}

/**
 * Set up initial commands to run after shell prompt is ready.
 * Commands are only sent for new sessions (not reattachments).
 */
export function setupInitialCommands(
	session: TerminalSession,
	initialCommands: string[] | undefined,
): void {
	if (!initialCommands || initialCommands.length === 0) {
		return
	}

	const initialCommandString = `${initialCommands.join(" && ")}\n`

	const dataHandler = session.pty.onData(() => {
		dataHandler.dispose()

		setTimeout(() => {
			if (session.isAlive) {
				session.pty.write(initialCommandString)
			}
		}, 100)
	})
}
