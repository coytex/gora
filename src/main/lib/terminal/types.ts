import type * as pty from "node-pty"
import type { ScrollbackBuffer } from "./scrollback"

export interface TerminalSession {
	pty: pty.IPty
	paneId: string
	workspaceId: string
	/** Terminal scope key: "path:<dir>" for shared (local mode) or "ws:<chatId>" for isolated (worktree mode) */
	scopeKey: string
	cwd: string
	cols: number
	rows: number
	lastActive: number
	/** Raw output kept on the server and returned by createOrAttach (replaces the renderer upload). */
	scrollback: ScrollbackBuffer
	/** Subscribers that asked the PTY to pause (socket backed up); it runs when the set is empty. */
	pauseTokens: Set<unknown>
	isAlive: boolean
	shell: string
	startTime: number
	usedFallback: boolean
}

export interface TerminalDataEvent {
	type: "data"
	data: string
	/** Characters written to this session so far, counting this chunk (see ScrollbackBuffer). */
	end?: number
}

export interface TerminalExitEvent {
	type: "exit"
	exitCode: number
	signal?: number
}

/** The stream was opened for a pane that has no live session (server restarted, session reaped). */
export interface TerminalGoneEvent {
	type: "gone"
}

export type TerminalEvent = TerminalDataEvent | TerminalExitEvent | TerminalGoneEvent

export interface SessionResult {
	isNew: boolean
	/**
	 * Output the session has produced (bounded). Also under the old name
	 * `serializedState` so a renderer that still replays that field keeps working.
	 */
	scrollback: string
	serializedState: string
	/** Value of the stream's `end` counter that `scrollback` is current to. */
	offset: number
}

export interface CreateSessionParams {
	paneId: string
	tabId?: string
	workspaceId?: string
	/** Terminal scope key: "path:<dir>" for shared (local mode) or "ws:<chatId>" for isolated (worktree mode) */
	scopeKey?: string
	workspaceName?: string
	workspacePath?: string
	rootPath?: string
	cwd?: string
	cols?: number
	rows?: number
	initialCommands?: string[]
	/** Extra environment variables merged into the PTY at spawn (e.g. engine routing keys) */
	env?: Record<string, string>
	/**
	 * Attach only: send at most this many characters of history and leave `serializedState` empty (it duplicated
	 * the same text on the wire). Absent = the whole buffer in both fields, as older renderers expect.
	 */
	historyChars?: number
}

export interface InternalCreateSessionParams extends CreateSessionParams {
	useFallbackShell?: boolean
}

export interface DetectedPort {
	port: number
	pid: number
	processName: string
	paneId: string
	workspaceId: string
	detectedAt: number
	address: string
}
