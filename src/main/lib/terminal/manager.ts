import { EventEmitter } from "node:events"
import { FALLBACK_SHELL, SHELL_CRASH_THRESHOLD_MS } from "./env"
import { portManager } from "./port-manager"
import { createSession, setupInitialCommands } from "./session"
import type {
	CreateSessionParams,
	SessionResult,
	TerminalSession,
} from "./types"

export class TerminalManager extends EventEmitter {
	private sessions = new Map<string, TerminalSession>()
	private pendingSessions = new Map<string, Promise<SessionResult>>()

	async createOrAttach(params: CreateSessionParams): Promise<SessionResult> {
		const { paneId, cols, rows } = params

		// Deduplicate concurrent calls (prevents race in React Strict Mode)
		const pending = this.pendingSessions.get(paneId)
		if (pending) {
			return pending
		}

		// Return existing session if alive
		const existing = this.sessions.get(paneId)
		if (existing?.isAlive) {
			existing.lastActive = Date.now()
			if (cols !== undefined && rows !== undefined) {
				this.resize({ paneId, cols, rows })
			}
			const snapshot = existing.scrollback.snapshot(params.historyChars)
			return {
				isNew: false,
				scrollback: snapshot.data,
				// A renderer that asked for a bounded history reads `scrollback`; the copy only doubles the payload
				serializedState: params.historyChars === undefined ? snapshot.data : "",
				offset: snapshot.end,
			}
		}

		// Create new session
		const creationPromise = this.doCreateSession(params)
		this.pendingSessions.set(paneId, creationPromise)

		try {
			return await creationPromise
		} finally {
			this.pendingSessions.delete(paneId)
		}
	}

	private async doCreateSession(
		params: CreateSessionParams & { useFallbackShell?: boolean },
	): Promise<SessionResult> {
		const { paneId, workspaceId, initialCommands } = params

		// Create the session
		const session = await createSession(params, (id, data, end) => {
			this.emit(`data:${id}`, data, end)
		})

		// Set up initial commands (only for new sessions)
		setupInitialCommands(session, initialCommands)

		// Set up exit handler with fallback logic
		this.setupExitHandler(session, params)

		this.sessions.set(paneId, session)

		portManager.registerSession(session, workspaceId || "")

		return {
			isNew: true,
			scrollback: "",
			serializedState: "",
			offset: 0,
		}
	}

	private setupExitHandler(
		session: TerminalSession,
		params: CreateSessionParams & { useFallbackShell?: boolean },
	): void {
		const { paneId } = params

		session.pty.onExit(async ({ exitCode, signal }) => {
			session.isAlive = false

			// Check if shell crashed quickly - try fallback
			const sessionDuration = Date.now() - session.startTime
			const crashedQuickly =
				sessionDuration < SHELL_CRASH_THRESHOLD_MS && exitCode !== 0

			if (crashedQuickly && !session.usedFallback) {
				console.warn(
					`[TerminalManager] Shell "${session.shell}" exited with code ${exitCode} after ${sessionDuration}ms, retrying with fallback shell "${FALLBACK_SHELL}"`,
				)

				// Only this session's own entry: a restart under the same pane id may already be registered
				if (this.sessions.get(paneId) === session) this.sessions.delete(paneId)

				try {
					await this.doCreateSession({
						...params,
						useFallbackShell: true,
					})
					return // Recovered - don't emit exit
				} catch (fallbackError) {
					console.error(
						"[TerminalManager] Fallback shell also failed:",
						fallbackError,
					)
				}
			}

			// Unregister from port manager (also removes detected ports)
			portManager.unregisterSession(paneId)

			this.emit(`exit:${paneId}`, exitCode, signal)

			// Clean up session after delay
			// (only if the pane still holds this session: a shell restarted under the same pane id must stay)
			const timeout = setTimeout(() => {
				if (this.sessions.get(paneId) === session) this.sessions.delete(paneId)
			}, 5000)
			timeout.unref()
		})
	}

	write(params: { paneId: string; data: string }): void {
		const { paneId, data } = params
		const session = this.sessions.get(paneId)

		if (!session || !session.isAlive) {
			throw new Error(`Terminal session ${paneId} not found or not alive`)
		}

		session.pty.write(data)
		session.lastActive = Date.now()
	}

	resize(params: { paneId: string; cols: number; rows: number }): void {
		const { paneId, cols, rows } = params

		// Validate geometry: cols and rows must be positive integers
		if (
			!Number.isInteger(cols) ||
			!Number.isInteger(rows) ||
			cols <= 0 ||
			rows <= 0
		) {
			console.warn(
				`[TerminalManager] Invalid resize geometry for ${paneId}: cols=${cols}, rows=${rows}. Must be positive integers.`,
			)
			return
		}

		const session = this.sessions.get(paneId)

		if (!session || !session.isAlive) {
			console.warn(
				`Cannot resize terminal ${paneId}: session not found or not alive`,
			)
			return
		}

		try {
			session.pty.resize(cols, rows)
			session.cols = cols
			session.rows = rows
			session.lastActive = Date.now()
		} catch (error) {
			console.error(
				`[TerminalManager] Failed to resize terminal ${paneId} (cols=${cols}, rows=${rows}):`,
				error,
			)
		}
	}

	signal(params: { paneId: string; signal?: string }): void {
		const { paneId, signal = "SIGTERM" } = params
		const session = this.sessions.get(paneId)

		if (!session || !session.isAlive) {
			console.warn(
				`Cannot signal terminal ${paneId}: session not found or not alive`,
			)
			return
		}

		session.pty.kill(signal)
		session.lastActive = Date.now()
	}

	async kill(params: { paneId: string }): Promise<void> {
		const { paneId } = params
		const session = this.sessions.get(paneId)

		if (!session) {
			console.warn(`Cannot kill terminal ${paneId}: session not found`)
			return
		}

		if (session.isAlive) {
			session.pty.kill()
		} else {
			this.sessions.delete(paneId)
		}
	}

	/**
	 * The renderer used to upload its serialised buffer here; the server keeps
	 * the scrollback itself now, so `serializedState` is accepted and ignored
	 * (an older renderer may still send it).
	 */
	detach(params: { paneId: string; serializedState?: string }): void {
		const { paneId } = params
		const session = this.sessions.get(paneId)

		if (!session) {
			console.warn(`Cannot detach terminal ${paneId}: session not found`)
			return
		}

		session.lastActive = Date.now()
	}

	/**
	 * Stop reading the PTY while a subscriber's socket is backed up. The shell
	 * blocks on its next write, and Ctrl+C still reaches it. Several
	 * subscribers each hold a token; the PTY runs again when none is left.
	 */
	pause(paneId: string, token: unknown): void {
		const session = this.sessions.get(paneId)
		if (!session || !session.isAlive || session.pauseTokens.has(token)) return
		session.pauseTokens.add(token)
		if (session.pauseTokens.size === 1) {
			try {
				session.pty.pause()
			} catch (error) {
				console.warn(`[TerminalManager] Failed to pause terminal ${paneId}:`, error)
			}
		}
	}

	/** Characters this session has written so far; 0 when there is no session. */
	outputEnd(paneId: string): number {
		return this.sessions.get(paneId)?.scrollback.end ?? 0
	}

	/**
	 * A subscriber reports it has received the output up to `end` (see the stream's flow control).
	 * `from` is the caller's connection: only the stream of that connection counts it.
	 */
	acknowledge(paneId: string, end: number, from?: unknown): void {
		this.emit(`ack:${paneId}`, end, from)
	}

	resume(paneId: string, token: unknown): void {
		const session = this.sessions.get(paneId)
		if (!session || !session.pauseTokens.delete(token)) return
		if (session.pauseTokens.size === 0 && session.isAlive) {
			try {
				session.pty.resume()
			} catch (error) {
				console.warn(`[TerminalManager] Failed to resume terminal ${paneId}:`, error)
			}
		}
	}

	clearScrollback(params: { paneId: string }): void {
		const { paneId } = params
		const session = this.sessions.get(paneId)

		if (!session) {
			console.warn(
				`Cannot clear scrollback for terminal ${paneId}: session not found`,
			)
			return
		}

		session.scrollback.clear()
		session.lastActive = Date.now()
	}

	getSession(
		paneId: string,
	): { isAlive: boolean; cwd: string; lastActive: number } | null {
		const session = this.sessions.get(paneId)
		if (!session) {
			return null
		}

		return {
			isAlive: session.isAlive,
			cwd: session.cwd,
			lastActive: session.lastActive,
		}
	}

	async killByWorkspaceId(
		workspaceId: string,
	): Promise<{ killed: number; failed: number }> {
		const sessionsToKill = Array.from(this.sessions.entries()).filter(
			([, session]) => session.workspaceId === workspaceId,
		)

		if (sessionsToKill.length === 0) {
			return { killed: 0, failed: 0 }
		}

		const results = await Promise.all(
			sessionsToKill.map(([paneId, session]) =>
				this.killSessionWithTimeout(paneId, session),
			),
		)

		const killed = results.filter(Boolean).length
		return { killed, failed: results.length - killed }
	}

	private async killSessionWithTimeout(
		paneId: string,
		session: TerminalSession,
	): Promise<boolean> {
		if (!session.isAlive) {
			this.sessions.delete(paneId)
			return true
		}

		return new Promise<boolean>((resolve) => {
			let resolved = false
			let sigtermTimeout: ReturnType<typeof setTimeout> | undefined
			let sigkillTimeout: ReturnType<typeof setTimeout> | undefined

			const cleanup = (success: boolean) => {
				if (resolved) return
				resolved = true
				this.off(`exit:${paneId}`, exitHandler)
				if (sigtermTimeout) clearTimeout(sigtermTimeout)
				if (sigkillTimeout) clearTimeout(sigkillTimeout)
				resolve(success)
			}

			const exitHandler = () => cleanup(true)
			this.once(`exit:${paneId}`, exitHandler)

			// Escalate to SIGKILL after 2s
			sigtermTimeout = setTimeout(() => {
				if (resolved || !session.isAlive) return

				try {
					session.pty.kill("SIGKILL")
				} catch (error) {
					console.error(`Failed to send SIGKILL to terminal ${paneId}:`, error)
				}

				// Force cleanup after another 500ms
				sigkillTimeout = setTimeout(() => {
					if (resolved) return
					if (session.isAlive) {
						console.error(
							`Terminal ${paneId} did not exit after SIGKILL, forcing cleanup`,
						)
						session.isAlive = false
						this.sessions.delete(paneId)
					}
					cleanup(false)
				}, 500)
				sigkillTimeout.unref()
			}, 2000)
			sigtermTimeout.unref()

			// Send SIGTERM
			try {
				session.pty.kill()
			} catch (error) {
				console.error(`Failed to send SIGTERM to terminal ${paneId}:`, error)
				session.isAlive = false
				this.sessions.delete(paneId)
				cleanup(false)
			}
		})
	}

	/** Alive sessions of every workspace (the status bar's count). */
	getAliveSessionCount(): number {
		let count = 0
		for (const session of this.sessions.values()) if (session.isAlive) count++
		return count
	}

	/** Shell pids of the alive sessions: the process janitor never touches what runs under one (a person is using it). */
	alivePids(): Set<number> {
		const pids = new Set<number>()
		for (const session of this.sessions.values()) {
			const pid = session.isAlive ? session.pty?.pid : undefined
			if (typeof pid === "number" && pid > 1) pids.add(pid)
		}
		return pids
	}

	getSessionCountByWorkspaceId(workspaceId: string): number {
		return Array.from(this.sessions.values()).filter(
			(session) => session.workspaceId === workspaceId && session.isAlive,
		).length
	}

	/**
	 * Get all alive sessions for a given scope key.
	 * Used by new workspaces to discover shared terminals.
	 */
	getSessionsByScopeKey(
		scopeKey: string,
	): Array<{ paneId: string; cwd: string; lastActive: number }> {
		return Array.from(this.sessions.values())
			.filter((session) => session.scopeKey === scopeKey && session.isAlive)
			.map((session) => ({
				paneId: session.paneId,
				cwd: session.cwd,
				lastActive: session.lastActive,
			}))
	}


	/**
	 * Send a newline to all terminals in a workspace to refresh their prompts.
	 * Useful after switching branches to update the branch name in prompts.
	 */
	refreshPromptsForWorkspace(workspaceId: string): void {
		for (const [paneId, session] of this.sessions.entries()) {
			if (session.workspaceId === workspaceId && session.isAlive) {
				try {
					session.pty.write("\n")
				} catch (error) {
					console.warn(
						`[TerminalManager] Failed to refresh prompt for pane ${paneId}:`,
						error,
					)
				}
			}
		}
	}

	detachAllListeners(): void {
		for (const event of this.eventNames()) {
			const name = String(event)
			if (name.startsWith("data:") || name.startsWith("exit:") || name.startsWith("ack:")) {
				this.removeAllListeners(event)
			}
		}
	}

	async cleanup(): Promise<void> {
		const exitPromises: Promise<void>[] = []

		for (const [paneId, session] of this.sessions.entries()) {
			if (session.isAlive) {
				const exitPromise = new Promise<void>((resolve) => {
					let timeoutId: ReturnType<typeof setTimeout> | undefined
					const exitHandler = () => {
						this.off(`exit:${paneId}`, exitHandler)
						if (timeoutId !== undefined) {
							clearTimeout(timeoutId)
						}
						resolve()
					}
					this.once(`exit:${paneId}`, exitHandler)

					timeoutId = setTimeout(() => {
						this.off(`exit:${paneId}`, exitHandler)
						resolve()
					}, 2000)
					timeoutId.unref()
				})

				exitPromises.push(exitPromise)
				session.pty.kill()
			}
		}

		await Promise.all(exitPromises)
		this.sessions.clear()
		this.removeAllListeners()
	}
}

/** Singleton terminal manager instance */
export const terminalManager = new TerminalManager()
