import { useEffect, useRef, useState, useCallback, useMemo } from "react"
import { usesCtrlAsPrimary } from "../../lib/utils/platform"
import type { Terminal as XTerm } from "@xterm/xterm"
import type { FitAddon } from "@xterm/addon-fit"
import type { SearchAddon } from "@xterm/addon-search"
import { useTheme } from "next-themes"
import { useSetAtom, useAtomValue } from "jotai"
import { toast } from "sonner"
import { trpc, trpcClient } from "../../lib/trpc"
import { translate } from "../../lib/i18n"
import { terminalCwdAtom } from "./atoms"
import { fullThemeDataAtom, terminalPredictiveEchoAtom } from "../../lib/atoms"
import {
  createTerminalInstance,
  getDefaultTerminalBg,
  setupClickToMoveCursor,
  setupContextMenuHandler,
  setupFocusListener,
  setupKeyboardHandler,
  setupPasteHandler,
  setupResizeHandlers,
} from "./helpers"
import { getTerminalTheme, getTerminalThemeFromVSCode } from "./config"
import { parseCwd } from "./parseCwd"
import { sanitizeForTitle } from "./commandBuffer"
import { shellEscapePaths } from "./utils"
import { TerminalSearch } from "./TerminalSearch"
import { createXtermPredictorScreen, isPredictableChar, PredictiveEcho, type PredictorScreen } from "./predictive-echo"
import { markTerminalEcho, recordTerminalOpen, recordTerminalPaint, recordTerminalPredict, recordTerminalRenderer } from "../../lib/perf/perf-log"
import { createTerminalFeel, probeGlobal } from "./terminal-feel"
import { trimToOffset } from "./stream-replay"
import { createTerminalInput, type TerminalInputSender } from "./terminal-input"
import type { TerminalProps, TerminalStreamEvent } from "./types"
import "@xterm/xterm/css/xterm.css"

/** What `terminal.write` throws when the server no longer has the session (it restarted, or the shell was reaped). */
const SESSION_MISSING = /not found or not alive/i
/** Least time between two restarts triggered by failed writes (a shell that dies at once must not loop). */
const WRITE_RESTART_COOLDOWN_MS = 3000

function isOfflineError(error: unknown): boolean {
  const data = (error as { data?: { cause?: string } } | null)?.data
  return data?.cause === "SERVER_OFFLINE" || /unreachable|SERVER_OFFLINE/i.test(String((error as Error)?.message ?? ""))
}

/** Keys held back while the server is unreachable: more than this is not a typist's backlog any more. */
const HELD_INPUT_MAX_CHARS = 8192
/** Keys held for an unreachable server are dropped after this long (old commands must not run minutes later). */
const HELD_INPUT_MAX_AGE_MS = 30_000
/** While keys are held, the connection is probed this often. */
const HELD_INPUT_RETRY_MS = 1000

/** Tell the server how much output arrived after this many characters (its flow control counts the rest as backlog). */
const ACK_EVERY_CHARS = 50_000

/**
 * How much history an attach asks for. The server keeps up to 1,000,000 characters; all of it crosses the tunnel
 * (about 0.7 s on a 15 Mbit/s link) and is parsed again on every chat switch. A few screens of context is what is
 * looked at after coming back. A server that predates the option sends everything, as before.
 */
export const ATTACH_HISTORY_CHARS = 300_000

export function Terminal({
  paneId,
  cwd,
  workspaceId,
  scopeKey,
  tabId,
  initialCommands,
  initialCwd,
  env,
  onOutput,
}: TerminalProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const xtermRef = useRef<XTerm | null>(null)
  const fitAddonRef = useRef<FitAddon | null>(null)
  const searchAddonRef = useRef<SearchAddon | null>(null)
  const isExitedRef = useRef(false)
  const commandBufferRef = useRef("")

  const [isSearchOpen, setIsSearchOpen] = useState(false)
  const [terminalCwd, setTerminalCwd] = useState<string | null>(
    initialCwd || cwd,
  )
  const setGlobalCwds = useSetAtom(terminalCwdAtom)

  // Theme detection
  const { resolvedTheme } = useTheme()
  const isDark = resolvedTheme === "dark"
  
  // VS Code theme data (if a full theme is selected)
  const fullThemeData = useAtomValue(fullThemeDataAtom)

  // Ref for terminalCwd to avoid effect re-runs when cwd changes
  const terminalCwdRef = useRef(terminalCwd)
  terminalCwdRef.current = terminalCwd

  // Ref for paneId to use in callbacks
  const paneIdRef = useRef(paneId)
  paneIdRef.current = paneId

  // Input and resize go through the vanilla client: no per-key React re-render, no
  // Mutation object kept in the cache, and the main process sends them over the open WebSocket.
  const inputRef = useRef<TerminalInputSender | null>(null)
  const screenRef = useRef<PredictorScreen | null>(null)
  const predictorRef = useRef<PredictiveEcho | null>(null)
  // Stream chunks wait here until createOrAttach has answered (its snapshot may already hold some of them)
  const attachedRef = useRef(false)
  const queuedRef = useRef<TerminalStreamEvent[]>([])
  const offsetRef = useRef<number | undefined>(undefined)
  const deliverRef = useRef<(event: TerminalStreamEvent) => void>(() => {})
  const recoverRef = useRef<(resend?: string) => void>(() => {})
  const resendHeldRef = useRef<() => void>(() => {})

  const echoMode = useAtomValue(terminalPredictiveEchoAtom)
  const echoModeRef = useRef(echoMode)
  echoModeRef.current = echoMode
  const isDarkRef = useRef(isDark)
  isDarkRef.current = isDark

  // Parse terminal data for cwd (OSC 7 sequences)
  const updateCwdFromData = useCallback(
    (data: string) => {
      const parsedCwd = parseCwd(data)
      if (parsedCwd !== null) {
        console.log("[Terminal] Parsed cwd from OSC-7:", parsedCwd)
        setTerminalCwd(parsedCwd)
        // Also update global atom for the tabs to show
        setGlobalCwds((prev) => ({
          ...prev,
          [paneIdRef.current]: parsedCwd,
        }))
      }
    },
    [setGlobalCwds],
  )

  const updateCwdRef = useRef(updateCwdFromData)
  updateCwdRef.current = updateCwdFromData
  const onOutputRef = useRef(onOutput)
  onOutputRef.current = onOutput

  // Handle stream data
  const handleStreamData = useCallback((event: TerminalStreamEvent) => {
    if (event.type === "gone") {
      // Opened for a pane with no live session. While the first createOrAttach is still
      // pending this is just the start-up race: that call creates the session.
      if (attachedRef.current && !isExitedRef.current) recoverRef.current()
      return
    }
    if (!attachedRef.current) {
      queuedRef.current.push(event)
      return
    }
    deliverRef.current(event)
  }, [])

  // Subscribe to terminal output. Always with the plain pane id: it is the one input every server version
  // accepts (the server starts counting acknowledgements with the first terminal.ack it receives).
  trpc.terminal.stream.useSubscription(paneId, {
    onData: handleStreamData,
    // The stream (re)started: the connection is back, keys that could not be sent go out once.
    onStarted: () => resendHeldRef.current(),
    onError: (err) => {
      console.error("[Terminal] Stream error:", err)
      xtermRef.current?.write(
        `\r\n\x1b[31m[Connection error: ${err.message}]\x1b[0m\r\n`,
      )
    },
    enabled: true,
  })

  // Initialize terminal
  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    console.log("[Terminal:useEffect] MOUNT - paneId:", paneId)
    console.log(
      "[Terminal:useEffect] Container rect:",
      container.getBoundingClientRect(),
    )

    let isUnmounted = false

    // Create xterm instance
    console.log("[Terminal:useEffect] Creating terminal instance...", {
      isDark: isDarkRef.current,
    })
    const { xterm, fitAddon, cleanup } = createTerminalInstance(
      container,
      {
        cwd: terminalCwdRef.current || cwd,
        isDark: isDarkRef.current,
        onFileLinkClick: (path, line, column) => {
          console.log("[Terminal] File link clicked:", path, line, column)
          // TODO: Open file in editor
        },
        onUrlClick: (url) => {
          console.log("[Terminal] URL clicked:", url)
          window.desktopApi.openExternal(url)
        },
        onRenderer: (name, reason) => {
          recordTerminalRenderer(name, reason)
          probeGlobal()?.samples?.push({ k: "renderer", v: name, reason: reason ?? null })
        },
      },
    )

    xtermRef.current = xterm
    fitAddonRef.current = fitAddon
    isExitedRef.current = false
    attachedRef.current = false
    queuedRef.current = []
    offsetRef.current = undefined

    // What the owner feels: key -> glyph painted, predictor counters, opening time (perf.log)
    const feel = createTerminalFeel({
      sink: {
        paint: recordTerminalPaint,
        counters: recordTerminalPredict,
        opened: recordTerminalOpen,
      },
      rtt: () => predictorRef.current?.roundTripMs ?? null,
    })
    const probe = probeGlobal()
    if (probe?.terms) probe.terms[paneId] = xterm

    // Every write to xterm goes through the screen so the predictor knows when it is idle.
    const xtermScreen = createXtermPredictorScreen(xterm)
    const screen: PredictorScreen = {
      get cols() {
        return xtermScreen.cols
      },
      isAlternate: () => xtermScreen.isAlternate(),
      isIdle: () => xtermScreen.isIdle(),
      row: () => xtermScreen.row(),
      write(data, done) {
        xtermScreen.write(data, () => {
          done?.()
          feel.written()
        })
      },
    }
    const predictor = new PredictiveEcho(screen, { mode: () => echoModeRef.current, onEvent: (event) => feel.predicted(event), trustedPrompts: !(probe as { noTrustedPrompts?: boolean } | null)?.noTrustedPrompts })
    screenRef.current = screen
    predictorRef.current = predictor

    // Lazy load search addon
    import("@xterm/addon-search").then(({ SearchAddon }) => {
      if (isUnmounted || !xtermRef.current) return
      const searchAddon = new SearchAddon()
      xtermRef.current.loadAddon(searchAddon)
      searchAddonRef.current = searchAddon
    })

    // History being replayed into xterm: the old output holds terminal queries (cursor position, device
    // attributes) and xterm answers them again through onData. Those answers are not typing and must not
    // reach the live shell. A counter, because a restart can replay again before the first replay finished.
    let replaying = 0
    // Keys the user types while the history is replayed wait here (xterm's answers to the queries in that history
    // are told apart by the keydown that comes with a real key) and go out once the replay is done.
    let heldReplayInput = ""
    let keyDownNow = false
    const markKeyDown = () => {
      keyDownNow = true
      setTimeout(() => {
        keyDownNow = false
      }, 0)
    }
    container.addEventListener("keydown", markKeyDown, true)
    let flushReplayInput = () => {}

    const notice = (text: string) => screen.write(`\r\n\x1b[33m${text}\x1b[0m\r\n`)

    // Last size the server knows: a resize that changes nothing still makes the shell redraw.
    const sentSize = { cols: xterm.cols, rows: xterm.rows }

    let offlineNoticeShown = false
    let lastWriteRestartAt = 0
    let restarting = false
    let resendAfterRestart = ""
    // Keys a write could not deliver because the server was unreachable (a socket that died with the
    // tunnel rejects them). They go out once when the connection is back; a second failure drops them.
    let heldInput = ""
    let resentInput = ""
    let heldSince = 0
    let lastSendError = ""
    let retryTimer: ReturnType<typeof setTimeout> | null = null
    // Held keys go first in the next batch: a key typed after the link came back must never overtake the ones before it
    const takeHeld = () => {
      if (!heldInput) return ""
      if (Date.now() - heldSince > HELD_INPUT_MAX_AGE_MS) {
        heldInput = ""
        heldSince = 0
        notice(translate("shell.terminal.notice.inputFailed", { message: lastSendError }))
        return ""
      }
      const held = heldInput
      heldInput = ""
      return held
    }
    // Probe the connection while keys are held, so they go out when it is back and not at the next output
    const scheduleRetry = () => {
      if (retryTimer !== null) return
      retryTimer = setTimeout(() => {
        retryTimer = null
        if (!heldInput || restarting || isUnmounted) return
        const held = takeHeld()
        if (!held) return
        input.write(held)
        input.flush()
      }, HELD_INPUT_RETRY_MS)
    }

    // performance.now() of the oldest typed key whose echo has not arrived (a keystroke is a short write; pastes are not)
    let keySentAt: number | null = null
    const input = createTerminalInput({
      takeHeld,
      send: (data) => {
        if (keySentAt === null && data.length <= 8) keySentAt = performance.now()
        return trpcClient.terminal.write.mutate({ paneId, data })
      },
      onError: (error, data) => {
        if (isUnmounted) return
        console.error("[Terminal] write failed:", error)
        if (isOfflineError(error)) {
          if (resentInput && data.startsWith(resentInput)) {
            // The one retry failed too: drop it and say so.
            resentInput = ""
            notice(translate("shell.terminal.notice.inputFailed", { message: error instanceof Error ? error.message : String(error) }))
            return
          }
          lastSendError = error instanceof Error ? error.message : String(error)
          if (heldSince === 0) heldSince = Date.now()
          heldInput = (data + heldInput).slice(-HELD_INPUT_MAX_CHARS)
          scheduleRetry()
          if (!offlineNoticeShown) {
            offlineNoticeShown = true
            notice(translate("shell.terminal.notice.offline"))
          }
          return
        }
        const message = error instanceof Error ? error.message : String(error)
        if (SESSION_MISSING.test(message)) {
          recoverRef.current(data)
          return
        }
        notice(translate("shell.terminal.notice.inputFailed", { message }))
      },
    })
    inputRef.current = input

    resendHeldRef.current = () => {
      if (!heldInput || restarting || isUnmounted) return
      const data = heldInput
      heldInput = ""
      resentInput = data
      input.write(data)
      input.flush()
    }

    // Output received so far and what the server was told: without these acks it pauses the shell
    // when a backlog builds up in the tunnel, so Ctrl+C stays effective during a flood.
    let ackedEnd = 0
    const acknowledge = (end: number | undefined) => {
      if (end === undefined) return
      if (end < ackedEnd) ackedEnd = 0 // a restarted shell counts from zero again
      if (end - ackedEnd < ACK_EVERY_CHARS) return
      ackedEnd = end
      trpcClient.terminal.ack.query({ paneId, end }).catch(() => {})
    }

    // Write one stream event to the screen (the predictor reconciles its guesses first)
    const deliver = (event: TerminalStreamEvent) => {
      if (event.type === "data" && event.data) {
        acknowledge(event.end)
        offlineNoticeShown = false
        resentInput = ""
        if (!heldInput) heldSince = 0
        resendHeldRef.current()
        if (keySentAt !== null) {
          // Output long after a key is a command's output, not its echo
          if (performance.now() - keySentAt < 2000) markTerminalEcho(keySentAt)
          keySentAt = null
        }
        const text = trimToOffset(event.data, event.end, offsetRef.current)
        if (text === null) return
        predictor.onOutput(text)
        updateCwdRef.current(text)
        onOutputRef.current?.()
      } else if (event.type === "exit") {
        isExitedRef.current = true
        predictor.reset()
        screen.write(`\r\n\r\n[Process exited with code ${event.exitCode}]\r\n[Press any key to restart]\r\n`)
      }
    }
    deliverRef.current = deliver

    /** The attach answered: replay the server's scrollback, then the chunks that queued up behind it. */
    const finishAttach = (result: { scrollback?: string; serializedState?: string; offset?: number }) => {
      predictor.reset()
      const history = result.scrollback ?? result.serializedState ?? ""
      feel.attached(history.length)
      if (history) {
        replaying += 1
        predictor.replay(history, () => {
          replaying -= 1
          if (replaying === 0) flushReplayInput()
        })
      }
      offsetRef.current = result.offset
      attachedRef.current = true
      const queued = queuedRef.current
      queuedRef.current = []
      for (const event of queued) deliver(event)
    }

    // (Re)start the shell under this pane id. `reason` "exit" is the user's key after the shell ended;
    // "lost" is a session the server no longer has (a deploy or restart killed it).
    const restartTerminal = async (reason: "exit" | "lost", resend = "") => {
      if (restarting) {
        resendAfterRestart += resend
        return
      }
      restarting = true
      resendAfterRestart = resend
      attachedRef.current = false
      queuedRef.current = []
      predictor.reset()
      feel.reopen()
      isExitedRef.current = false
      if (reason === "exit") xterm.clear()
      else notice(translate("shell.terminal.notice.restarted"))
      try {
        const result = await trpcClient.terminal.createOrAttach.mutate({
          paneId,
          tabId,
          workspaceId,
          scopeKey,
          cols: xterm.cols,
          rows: xterm.rows,
          cwd: terminalCwdRef.current || cwd,
          historyChars: ATTACH_HISTORY_CHARS,
        })
        if (isUnmounted) return
        sentSize.cols = xterm.cols
        sentSize.rows = xterm.rows
        finishAttach(result)
        if (resendAfterRestart) input.write(resendAfterRestart)
      } catch (err) {
        if (isUnmounted) return
        finishAttach({})
        screen.write(`\x1b[31m[Failed to restart terminal: ${err instanceof Error ? err.message : String(err)}]\x1b[0m\r\n`)
      } finally {
        restarting = false
        resendAfterRestart = ""
      }
    }
    recoverRef.current = (resend) => {
      // A failed write or a "gone" event: restart once, resend what failed. Not in a loop.
      const now = Date.now()
      if (!restarting && now - lastWriteRestartAt < WRITE_RESTART_COOLDOWN_MS) return
      if (!restarting) lastWriteRestartAt = now
      void restartTerminal("lost", resend)
    }

    // Input handler
    const handleTerminalInput = (data: string) => {
      if (replaying > 0) {
        if (keyDownNow && !isExitedRef.current) heldReplayInput += data
        return
      }
      if (isExitedRef.current) {
        void restartTerminal("exit")
        return
      }
      // A typed character or a backspace: how long until its glyph is on screen
      if (isPredictableChar(data) || data === "\x7f" || data === "\b") feel.key()
      predictor.onInput(data)
      input.write(data)
    }

    flushReplayInput = () => {
      if (!heldReplayInput || isUnmounted) return
      const held = heldReplayInput
      heldReplayInput = ""
      handleTerminalInput(held)
    }

    // Key handler for command buffer (tab title)
    const handleKeyPress = (event: {
      key: string
      domEvent: KeyboardEvent
    }) => {
      const { domEvent } = event
      if (domEvent.key === "Enter") {
        const title = sanitizeForTitle(commandBufferRef.current)
        if (title) {
          // TODO: Set tab title
        }
        commandBufferRef.current = ""
      } else if (domEvent.key === "Backspace") {
        commandBufferRef.current = commandBufferRef.current.slice(0, -1)
      } else if (domEvent.key === "c" && domEvent.ctrlKey) {
        commandBufferRef.current = ""
      } else if (
        domEvent.key.length === 1 &&
        !domEvent.ctrlKey &&
        !domEvent.metaKey
      ) {
        commandBufferRef.current += domEvent.key
      }
    }

    // Create or attach to session
    trpcClient.terminal.createOrAttach
      .mutate({
        paneId,
        tabId,
        workspaceId,
        scopeKey,
        cols: xterm.cols,
        rows: xterm.rows,
        cwd: initialCwd || cwd,
        initialCommands,
        env,
        historyChars: ATTACH_HISTORY_CHARS,
      })
      .then((result) => {
        if (isUnmounted) return
        finishAttach(result)
        xterm.focus()
      })
      .catch((err: Error) => {
        if (isUnmounted) return
        finishAttach({})
        screen.write(`\x1b[31m[Failed to start terminal: ${err.message}]\x1b[0m\r\n`)
      })

    // Set up handlers
    const inputDisposable = xterm.onData(handleTerminalInput)
    const keyDisposable = xterm.onKey(handleKeyPress)

    const handleClear = () => {
      xterm.clear()
      predictor.reset()
      trpcClient.terminal.clearScrollback.mutate({ paneId }).catch(() => {})
    }

    const handleWrite = (data: string) => {
      if (!isExitedRef.current) {
        predictor.onInput(data)
        input.write(data)
      }
    }

    const cleanupKeyboard = setupKeyboardHandler(xterm, {
      onShiftEnter: () => handleWrite("\x1b\r"), // ESC + CR for line continuation
      onClear: handleClear,
    })

    const cleanupClickToMove = setupClickToMoveCursor(xterm, {
      onWrite: handleWrite,
    })

    const cleanupFocus = setupFocusListener(xterm, () => {
      // TODO: Set focused pane
    })

    const cleanupResize = setupResizeHandlers(
      container,
      xterm,
      fitAddon,
      (cols, rows) => {
        if (cols === sentSize.cols && rows === sentSize.rows) return
        sentSize.cols = cols
        sentSize.rows = rows
        trpcClient.terminal.resize.mutate({ paneId, cols, rows }).catch((err: unknown) => {
          console.warn("[Terminal] resize failed:", err)
          // The server still has the old size: forget what was "sent" so the next resize event retries
          sentSize.cols = 0
          sentSize.rows = 0
        })
      },
    )

    const cleanupPaste = setupPasteHandler(xterm, {
      onPaste: (text) => {
        commandBufferRef.current += text
      },
    })

    const cleanupContextMenu = setupContextMenuHandler(xterm, {
      onCopy: () => {
        toast.success("Copied to clipboard")
      },
      onPaste: (text) => {
        commandBufferRef.current += text
      },
      onCopyError: () => {
        toast.error("Failed to copy to clipboard")
      },
      onPasteError: () => {
        toast.error("Failed to paste from clipboard")
      },
    })

    // Cleanup on unmount
    return () => {
      console.log("[Terminal:useEffect] UNMOUNT - paneId:", paneId)
      isUnmounted = true
      if (retryTimer !== null) clearTimeout(retryTimer)
      container.removeEventListener("keydown", markKeyDown, true)
      inputDisposable.dispose()
      keyDisposable.dispose()
      cleanupKeyboard()
      cleanupClickToMove()
      cleanupFocus?.()
      cleanupResize()
      cleanupPaste()
      cleanupContextMenu()
      cleanup()

      feel.flush()
      if (probe?.terms) delete probe.terms[paneId]

      // Keys typed in the last few milliseconds still go out
      input.flush()
      input.dispose()
      predictor.dispose()

      // Detach instead of kill - keeps session alive for reattach. The server keeps the scrollback
      // itself, so nothing is serialised and uploaded here.
      trpcClient.terminal.detach.mutate({ paneId }).catch(() => {})

      console.log("[Terminal:useEffect] Disposing xterm...")
      xterm.dispose()
      xtermRef.current = null
      fitAddonRef.current = null
      searchAddonRef.current = null
      inputRef.current = null
      screenRef.current = null
      predictorRef.current = null
      attachedRef.current = false
      queuedRef.current = []
      deliverRef.current = () => {}
      recoverRef.current = () => {}
      console.log("[Terminal:useEffect] UNMOUNT complete")
    }
    // Note: terminalCwd is accessed via ref to avoid remounting on cwd changes. The theme is
    // applied live by the effect below, so a theme switch must not recreate the terminal.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paneId, cwd, workspaceId, tabId, initialCwd, initialCommands])

  // Update theme when isDark changes or VS Code theme changes (without recreating terminal)
  useEffect(() => {
    if (xtermRef.current) {
      const newTheme = getTerminalThemeFromVSCode(fullThemeData?.colors, isDark)
      xtermRef.current.options.theme = newTheme
    }
  }, [isDark, fullThemeData])

  // Keyboard shortcut for search
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Cmd+F on the Mac; Ctrl+Shift+F elsewhere, because Ctrl+F belongs to the shell (readline "forward")
      const searchChord = usesCtrlAsPrimary() ? e.ctrlKey && !e.metaKey && e.shiftKey : e.metaKey && !e.shiftKey
      if (e.key.toLowerCase() === "f" && searchChord) {
        e.preventDefault()
        setIsSearchOpen((prev) => !prev)
      }
    }

    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [])

  // Drag and drop files
  const handleDragOver = useCallback((event: React.DragEvent) => {
    event.preventDefault()
    event.dataTransfer.dropEffect = "copy"
  }, [])

  const handleDrop = useCallback(
    (event: React.DragEvent) => {
      event.preventDefault()

      const files = Array.from(event.dataTransfer.files)
      if (files.length === 0) return

      // Get file paths (Electron exposes webUtils)
      const paths = files.map((file) => {
        // @ts-expect-error - Electron's webUtils API
        return window.webUtils?.getPathForFile?.(file) || file.name
      })
      const text = shellEscapePaths(paths)

      if (!isExitedRef.current) {
        predictorRef.current?.onInput(text)
        inputRef.current?.write(text)
      }
    },
    [],
  )

  const terminalBg = useMemo(() => {
    // Use VS Code theme terminal background if available
    if (fullThemeData?.colors?.["terminal.background"]) {
      return fullThemeData.colors["terminal.background"]
    }
    if (fullThemeData?.colors?.["editor.background"]) {
      return fullThemeData.colors["editor.background"]
    }
    return getDefaultTerminalBg(isDark)
  }, [isDark, fullThemeData])

  return (
    <div
      role="application"
      className="relative h-full w-full overflow-hidden"
      style={{ backgroundColor: terminalBg }}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      <TerminalSearch
        searchAddon={searchAddonRef.current}
        isOpen={isSearchOpen}
        onClose={() => setIsSearchOpen(false)}
      />
      <div
        ref={containerRef}
        className="h-full w-full"
        style={{ padding: "8px" }}
      />
    </div>
  )
}
