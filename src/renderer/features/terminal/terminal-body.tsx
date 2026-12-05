"use client"

import { useAtom, useAtomValue, useSetAtom } from "jotai"
import { useTheme } from "next-themes"
import { motion } from "motion/react"
import { useCallback, useEffect, useMemo, useRef } from "react"
import { fullThemeDataAtom } from "../../lib/atoms"
import { trpc } from "../../lib/trpc"
import { Terminal } from "./terminal"
import { TerminalTabs } from "./terminal-tabs"
import { getDefaultTerminalBg } from "./helpers"
import { activeTerminalIdAtom, terminalCwdAtom, terminalsAtom } from "./atoms"
import { getNextTerminalName } from "./terminal-names"
import { translate, useT } from "../../lib/i18n"
import type { TerminalInstance } from "./types"
import { isSharedTerminalScope } from "./utils"

interface TerminalBodyProps {
  /** Chat ID (kept for the caller: the open state of the section is the dock's, not the terminal's) */
  chatId: string
  /** Scope key for terminal sharing: "path:<dir>" (shared) or "ws:<chatId>" (isolated) */
  scopeKey: string
  cwd: string
  workspaceId: string
  tabId?: string
  initialCommands?: string[]
  /** New output from the active session */
  onOutput?: () => void
}

function generateTerminalId(): string {
  return crypto.randomUUID().slice(0, 8)
}

function generatePaneId(scopeKey: string, terminalId: string): string {
  return `${scopeKey}:term:${terminalId}`
}

/**
 * «Новый терминал»: a new session in the scope, made the active one. The section header and the body share it.
 */
export function useCreateTerminal(scopeKey: string): () => void {
  const [allTerminals, setAllTerminals] = useAtom(terminalsAtom)
  const setAllActiveIds = useSetAtom(activeTerminalIdAtom)
  const scopeKeyRef = useRef(scopeKey)
  scopeKeyRef.current = scopeKey
  const terminalsRef = useRef(allTerminals)
  terminalsRef.current = allTerminals
  return useCallback(() => {
    const currentScopeKey = scopeKeyRef.current
    const currentTerminals = terminalsRef.current[currentScopeKey] || []
    const id = generateTerminalId()
    const paneId = generatePaneId(currentScopeKey, id)
    const name = getNextTerminalName(currentTerminals)
    const newTerminal: TerminalInstance = { id, paneId, name, createdAt: Date.now() }
    setAllTerminals((prev) => ({
      ...prev,
      [currentScopeKey]: [...(prev[currentScopeKey] || []), newTerminal],
    }))
    setAllActiveIds((prev) => ({ ...prev, [currentScopeKey]: id }))
  }, [setAllTerminals, setAllActiveIds])
}

/** How many sessions the scope has (the section header shows it from two on). */
export function useTerminalCount(scopeKey: string | null | undefined): number {
  const all = useAtomValue(terminalsAtom)
  return scopeKey ? (all[scopeKey]?.length ?? 0) : 0
}

/**
 * The body of the «Терминал» section, taken out of TerminalBottomPanelContent in terminal-sidebar.tsx: the session
 * tabs on top (only from two sessions on: one session needs no tab row) and the xterm below. «Новый терминал» and
 * the collapse are in the section header.
 */
export function TerminalBody({
  scopeKey,
  cwd,
  workspaceId,
  tabId,
  initialCommands,
  onOutput,
}: TerminalBodyProps) {
  const t = useT()
  const [allTerminals, setAllTerminals] = useAtom(terminalsAtom)
  const [allActiveIds, setAllActiveIds] = useAtom(activeTerminalIdAtom)
  const terminalCwds = useAtomValue(terminalCwdAtom)
  const trpcUtils = trpc.useUtils()

  const { resolvedTheme } = useTheme()
  const isDark = resolvedTheme === "dark"
  const fullThemeData = useAtomValue(fullThemeDataAtom)

  const terminalBg = useMemo(() => {
    if (fullThemeData?.colors?.["terminal.background"]) {
      return fullThemeData.colors["terminal.background"]
    }
    if (fullThemeData?.colors?.["editor.background"]) {
      return fullThemeData.colors["editor.background"]
    }
    return getDefaultTerminalBg(isDark)
  }, [isDark, fullThemeData])

  const terminals = useMemo(
    () => allTerminals[scopeKey] || [],
    [allTerminals, scopeKey],
  )
  const activeTerminalId = useMemo(
    () => allActiveIds[scopeKey] || null,
    [allActiveIds, scopeKey],
  )
  const activeTerminal = useMemo(
    () => terminals.find((t) => t.id === activeTerminalId) || null,
    [terminals, activeTerminalId],
  )

  const killMutation = trpc.terminal.kill.useMutation()

  const scopeKeyRef = useRef(scopeKey)
  scopeKeyRef.current = scopeKey
  const terminalsRef = useRef(terminals)
  terminalsRef.current = terminals
  const activeTerminalIdRef = useRef(activeTerminalId)
  activeTerminalIdRef.current = activeTerminalId

  const createTerminal = useCreateTerminal(scopeKey)

  const selectTerminal = useCallback(
    (id: string) => {
      setAllActiveIds((prev) => ({ ...prev, [scopeKeyRef.current]: id }))
    },
    [setAllActiveIds],
  )

  const closeTerminal = useCallback(
    (id: string) => {
      const currentScopeKey = scopeKeyRef.current
      const currentTerminals = terminalsRef.current
      const currentActiveId = activeTerminalIdRef.current
      const terminal = currentTerminals.find((t) => t.id === id)
      if (!terminal) return
      killMutation.mutate({ paneId: terminal.paneId })
      const newTerminals = currentTerminals.filter((t) => t.id !== id)
      setAllTerminals((prev) => ({ ...prev, [currentScopeKey]: newTerminals }))
      if (currentActiveId === id) {
        const newActive = newTerminals[newTerminals.length - 1]?.id || null
        setAllActiveIds((prev) => ({ ...prev, [currentScopeKey]: newActive }))
      }
    },
    [setAllTerminals, setAllActiveIds, killMutation],
  )

  const renameTerminal = useCallback(
    (id: string, name: string) => {
      const currentScopeKey = scopeKeyRef.current
      setAllTerminals((prev) => ({
        ...prev,
        [currentScopeKey]: (prev[currentScopeKey] || []).map((t) =>
          t.id === id ? { ...t, name } : t,
        ),
      }))
    },
    [setAllTerminals],
  )

  const closeOtherTerminals = useCallback(
    (id: string) => {
      const currentScopeKey = scopeKeyRef.current
      const currentTerminals = terminalsRef.current
      currentTerminals.forEach((terminal) => {
        if (terminal.id !== id) {
          killMutation.mutate({ paneId: terminal.paneId })
        }
      })
      const remainingTerminal = currentTerminals.find((t) => t.id === id)
      setAllTerminals((prev) => ({
        ...prev,
        [currentScopeKey]: remainingTerminal ? [remainingTerminal] : [],
      }))
      setAllActiveIds((prev) => ({ ...prev, [currentScopeKey]: id }))
    },
    [setAllTerminals, setAllActiveIds, killMutation],
  )

  const closeTerminalsToRight = useCallback(
    (id: string) => {
      const currentScopeKey = scopeKeyRef.current
      const currentTerminals = terminalsRef.current
      const index = currentTerminals.findIndex((t) => t.id === id)
      if (index === -1) return
      const terminalsToClose = currentTerminals.slice(index + 1)
      terminalsToClose.forEach((terminal) => {
        killMutation.mutate({ paneId: terminal.paneId })
      })
      const remainingTerminals = currentTerminals.slice(0, index + 1)
      setAllTerminals((prev) => ({ ...prev, [currentScopeKey]: remainingTerminals }))
      const currentActiveId = activeTerminalIdRef.current
      if (currentActiveId && !remainingTerminals.find((t) => t.id === currentActiveId)) {
        setAllActiveIds((prev) => ({
          ...prev,
          [currentScopeKey]: remainingTerminals[remainingTerminals.length - 1]?.id || null,
        }))
      }
    },
    [setAllTerminals, setAllActiveIds, killMutation],
  )

  // Auto-create first terminal or discover shared terminals
  useEffect(() => {
    if (terminals.length > 0) return

    if (isSharedTerminalScope(scopeKey)) {
      trpcUtils.terminal.listSessionsByScopeKey
        .fetch({ scopeKey })
        .then((sessions) => {
          if (sessions.length > 0) {
            const instances = sessions.map((s, i) => ({
              id: s.paneId.split(":term:")[1] || generateTerminalId(),
              paneId: s.paneId,
              name: translate("shell.terminal.name", { n: i + 1 }),
              createdAt: s.lastActive,
            }))
            setAllTerminals((prev) => ({ ...prev, [scopeKey]: instances }))
            setAllActiveIds((prev) => ({
              ...prev,
              [scopeKey]: instances[0]?.id || null,
            }))
          } else {
            createTerminal()
          }
        })
        .catch(() => {
          createTerminal()
        })
    } else {
      createTerminal()
    }
  }, [terminals.length, scopeKey, createTerminal, trpcUtils, setAllTerminals, setAllActiveIds])

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden">
      {/* Session tabs: only from two sessions on («+» is in the section header) */}
      {terminals.length > 1 && (
      <div
        className="flex flex-shrink-0 items-center gap-1 border-b border-hairline pl-1 pr-2 py-1"
        style={{ backgroundColor: terminalBg }}
      >
          <TerminalTabs
            terminals={terminals}
            activeTerminalId={activeTerminalId}
            cwds={terminalCwds}
            initialCwd={cwd}
            terminalBg={terminalBg}
            onSelectTerminal={selectTerminal}
            onCloseTerminal={closeTerminal}
            onCloseOtherTerminals={closeOtherTerminals}
            onCloseTerminalsToRight={closeTerminalsToRight}
            onCreateTerminal={createTerminal}
            onRenameTerminal={renameTerminal}
            hidePlusButton
          />
      </div>
      )}

      {/* Terminal content */}
      <div className="min-h-0 min-w-0 flex-1 overflow-hidden" style={{ backgroundColor: terminalBg }}>
        {activeTerminal ? (
          <motion.div
            key={activeTerminal.paneId}
            className="h-full"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0 }}
          >
            <Terminal
              paneId={activeTerminal.paneId}
              cwd={cwd}
              workspaceId={workspaceId}
              scopeKey={scopeKey}
              tabId={tabId}
              initialCommands={initialCommands}
              initialCwd={cwd}
              onOutput={onOutput}
            />
          </motion.div>
        ) : (
          <div className="flex h-full items-center justify-center text-body text-muted-foreground">
            {t("shell.terminal.noneOpen")}
          </div>
        )}
      </div>
    </div>
  )
}
