import fs from "node:fs/promises"
import path from "node:path"
import { z } from "zod"
import { router, publicProcedure } from "../index"
import { observable } from "@trpc/server/observable"
import { terminalManager } from "../../terminal/manager"
import { bufferedAmountOf, createBackpressure, socketOf } from "../../terminal/backpressure"
import type { TerminalEvent } from "../../terminal/types"
import { TRPCError } from "@trpc/server"
import { statSync } from "node:fs"
import { assertDevicePath, deviceScopeOf } from "../../device-file-scope"
import { deviceRoleForbidden } from "../device-access"
import { projectsRoot } from "../../project-roots"

export const terminalRouter = router({
	/**
	 * Create or attach to an existing terminal session.
	 * Returns the server-side scrollback (and the stream offset it is current to) when reattaching.
	 */
	createOrAttach: publicProcedure
		.input(
			z.object({
				paneId: z.string().min(1),
				tabId: z.string().optional(),
				workspaceId: z.string().optional(),
				scopeKey: z.string().optional(),
				cols: z.number().int().positive().optional(),
				rows: z.number().int().positive().optional(),
				cwd: z.string().optional(),
				initialCommands: z.array(z.string()).optional(),
				env: z.record(z.string()).optional(),
				historyChars: z.number().int().min(0).max(2_000_000).optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const scope = deviceScopeOf(ctx, { terminal: true })
			// Without a cwd the shell would start in the home folder (terminal/session.ts):
			// a confined device starts in the projects root instead.
			const cwd = input.cwd ?? (scope ? (projectsRoot() ?? undefined) : undefined)
			if (scope && cwd === undefined) {
				throw deviceRoleForbidden(ctx.deviceRoleValue ?? { preset: "custom" }, "path", "files", scope)
			}
			if (cwd !== undefined) {
				assertDevicePath(ctx, cwd, { terminal: true, write: false })
				// A missing cwd falls back to the home folder (terminal/session.ts),
				// so a confined device must name a directory that exists.
				if (scope) {
					let isDirectory = false
					try {
						isDirectory = statSync(cwd).isDirectory()
					} catch {
						isDirectory = false
					}
					if (!isDirectory) {
						throw deviceRoleForbidden(ctx.deviceRoleValue ?? { preset: "custom" }, "path", "files", scope)
					}
				}
			}
			try {
				const result = await terminalManager.createOrAttach(cwd === input.cwd ? input : { ...input, cwd })
				return {
					paneId: input.paneId,
					isNew: result.isNew,
					serializedState: result.serializedState,
					scrollback: result.scrollback,
					offset: result.offset,
				}
			} catch (err) {
				console.error("[TerminalRouter] createOrAttach error:", err)
				throw new TRPCError({
					code: "INTERNAL_SERVER_ERROR",
					message:
						err instanceof Error ? err.message : "Failed to create terminal",
				})
			}
		}),

	write: publicProcedure
		.input(
			z.object({
				paneId: z.string().min(1),
				data: z.string(),
			}),
		)
		.mutation(({ input }) => {
			terminalManager.write(input)
		}),

	resize: publicProcedure
		.input(
			z.object({
				paneId: z.string().min(1),
				cols: z.number().int().positive(),
				rows: z.number().int().positive(),
			}),
		)
		.mutation(({ input }) => {
			terminalManager.resize(input)
		}),

	/**
	 * Send a signal to the terminal process.
	 */
	signal: publicProcedure
		.input(
			z.object({
				paneId: z.string().min(1),
				signal: z.string().optional(),
			}),
		)
		.mutation(({ input }) => {
			terminalManager.signal(input)
		}),

	/**
	 * Kill terminal session - actually terminate it.
	 */
	kill: publicProcedure
		.input(
			z.object({
				paneId: z.string().min(1),
			}),
		)
		.mutation(async ({ input }) => {
			await terminalManager.kill(input)
		}),

	/**
	 * Detach from terminal - keep session alive.
	 * Called on component unmount. Stores serialized state for recovery.
	 */
	detach: publicProcedure
		.input(
			z.object({
				paneId: z.string().min(1),
				serializedState: z.string().optional(),
			}),
		)
		.mutation(({ input }) => {
			terminalManager.detach(input)
		}),

	/**
	 * Clear scrollback buffer for terminal (used by Cmd+K / clear command)
	 */
	clearScrollback: publicProcedure
		.input(z.object({ paneId: z.string().min(1) }))
		.mutation(({ input }) => {
			terminalManager.clearScrollback(input)
		}),

	getSession: publicProcedure
		.input(z.string().min(1))
		.query(({ input: paneId }) => {
			return terminalManager.getSession(paneId)
		}),

	/**
	 * Get count of active terminal sessions for a workspace
	 */
	getActiveSessionCount: publicProcedure
		.input(z.object({ workspaceId: z.string() }))
		.query(({ input }) => {
			return terminalManager.getSessionCountByWorkspaceId(input.workspaceId)
		}),

	/**
	 * List alive terminal sessions for a given scope key.
	 * Used by new workspaces to discover shared terminals (local mode).
	 */
	listSessionsByScopeKey: publicProcedure
		.input(z.object({ scopeKey: z.string() }))
		.query(({ input }) => {
			return terminalManager.getSessionsByScopeKey(input.scopeKey)
		}),

	/**
	 * Get workspace cwd for terminal initialization
	 */
	getWorkspaceCwd: publicProcedure.input(z.string()).query(({ input }) => {
		// For now, just return null - the workspace path comes from the chat/project
		// In the future this could look up the workspace's root directory
		return null
	}),

	/**
	 * List directory contents for navigation
	 */
	listDirectory: publicProcedure
		.input(z.object({ dirPath: z.string() }))
		.query(async ({ ctx, input }) => {
			const { dirPath } = input
			assertDevicePath(ctx, dirPath, { terminal: true })

			try {
				const entries = await fs.readdir(dirPath, { withFileTypes: true })

				const items = entries
					.filter((entry) => !entry.name.startsWith("."))
					.map((entry) => ({
						name: entry.name,
						path: path.join(dirPath, entry.name),
						isDirectory: entry.isDirectory(),
					}))
					.sort((a, b) => {
						// Directories first, then alphabetical
						if (a.isDirectory && !b.isDirectory) return -1
						if (!a.isDirectory && b.isDirectory) return 1
						return a.name.localeCompare(b.name)
					})

				// Get parent directory
				const parentPath = path.dirname(dirPath)
				const hasParent = parentPath !== dirPath

				return {
					currentPath: dirPath,
					parentPath: hasParent ? parentPath : null,
					items,
				}
			} catch {
				return {
					currentPath: dirPath,
					parentPath: null,
					items: [],
					error: "Unable to read directory",
				}
			}
		}),

	/**
	 * The renderer reports how much of the stream it has received; the stream's
	 * flow control counts the rest as backlog. A query on purpose: it changes no
	 * data, only the pace of the caller's own stream, so a device that may only
	 * read the terminal (role map: "read") must be able to send it, and the role
	 * map requires every mutation to be a write.
	 */
	ack: publicProcedure
		.input(z.object({ paneId: z.string().min(1), end: z.number().int().nonnegative() }))
		.query(({ ctx, input }) => {
			// Counted only by the stream of the caller's own connection: another device on the pane (or a read-only one) cannot release its brake
			terminalManager.acknowledge(input.paneId, input.end, socketOf(ctx))
			return null
		}),

	/**
	 * Terminal output. Always subscribed with the plain pane id (the input an older server also accepts).
	 * Acknowledgement-based flow control starts with the first `terminal.ack` from the subscriber's own
	 * connection: an old client never sends one and is braked by the socket's send buffer alone.
	 * `{ paneId, acks: true }` is still accepted and starts it at once.
	 */
	stream: publicProcedure
		.input(z.union([z.string().min(1), z.object({ paneId: z.string().min(1), acks: z.boolean().optional() })]))
		.subscription(({ ctx, input }) => {
			const paneId = typeof input === "string" ? input : input.paneId
			let acks = typeof input === "string" ? false : input.acks === true
			const owner = socketOf(ctx)
			return observable<TerminalEvent>((emit) => {
				const token = Symbol(paneId)
				// Characters sent and acknowledged since this subscription began (or since the shell restarted).
				let sentEnd = terminalManager.outputEnd(paneId)
				let ackedEnd = sentEnd
				const backpressure = createBackpressure({
					getBuffered: () => Math.max(bufferedAmountOf(ctx), acks ? sentEnd - ackedEnd : 0),
					pause: () => terminalManager.pause(paneId, token),
					resume: () => terminalManager.resume(paneId, token),
				})

				const onData = (data: string, end?: number) => {
					if (end !== undefined) {
						// A restarted shell counts from zero again
						if (end < sentEnd) ackedEnd = 0
						sentEnd = end
					}
					emit.next({ type: "data", data, end })
					backpressure.check()
				}

				const onAck = (end: number, from: unknown) => {
					if (from !== owner) return
					acks = true
					if (end > ackedEnd) ackedEnd = end
					backpressure.check()
				}

				// The stream stays open after an exit: the renderer restarts the shell under the same pane id.
				const onExit = (exitCode: number, signal?: number) => {
					emit.next({ type: "exit", exitCode, signal })
				}

				terminalManager.on(`data:${paneId}`, onData)
				terminalManager.on(`exit:${paneId}`, onExit)
				terminalManager.on(`ack:${paneId}`, onAck)

				// No live session behind this pane (the server restarted, the session was reaped):
				// say so, or the terminal stays frozen until the component remounts.
				if (!terminalManager.getSession(paneId)?.isAlive) emit.next({ type: "gone" })

				return () => {
					backpressure.dispose()
					terminalManager.off(`data:${paneId}`, onData)
					terminalManager.off(`exit:${paneId}`, onExit)
					terminalManager.off(`ack:${paneId}`, onAck)
				}
			})
		}),
})
