export interface TerminalDataEvent {
  type: "data"
  data: string
  end?: number
}

export interface TerminalExitEvent {
  type: "exit"
  exitCode: number
  signal?: number
}

export interface TerminalGoneEvent {
  type: "gone"
}

export type TerminalEvent = TerminalDataEvent | TerminalExitEvent | TerminalGoneEvent

export interface TerminalProps {
  paneId: string
  cwd: string
  workspaceId?: string
  /** Terminal scope key for shared terminal support */
  scopeKey?: string
  tabId?: string
  initialCommands?: string[]
  initialCwd?: string
  /** Extra env injected into the PTY at spawn (e.g. engine OpenRouter routing) */
  env?: Record<string, string>
  /** New output arrived from the shell (the dock lights «Терминал» while it is collapsed) */
  onOutput?: () => void
}

export interface TerminalStreamEvent {
  type: "data" | "exit" | "gone"
  data?: string
  /** Characters the session had written when this chunk ended (server scrollback offset). */
  end?: number
  exitCode?: number
  signal?: number
}

/**
 * Represents a terminal instance in the multi-terminal system.
 * Each chat can have multiple terminal instances.
 */
export interface TerminalInstance {
  /** Unique terminal id (nanoid) */
  id: string
  /** Full paneId for TerminalManager: `${chatId}:term:${id}` */
  paneId: string
  /** Display name: "Terminal 1", "Terminal 2", etc. */
  name: string
  /** Creation timestamp */
  createdAt: number
}
