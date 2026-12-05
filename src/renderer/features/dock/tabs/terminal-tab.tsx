"use client"

import { memo, useRef } from "react"
import { TerminalNew } from "../../../icons/gora"
import { IconAction } from "../../../components/ui/icon-action"
import { useT } from "../../../lib/i18n"
import { trpc } from "../../../lib/trpc"
import { isWebBuild } from "../../../lib/utils/platform"
import { TerminalBody, useCreateTerminal } from "../../terminal/terminal-body"

export { useTerminalCount } from "../../terminal/terminal-body"
import { useFocusOnRequest } from "./use-focus-on-request"

export interface TerminalTabProps {
  chatId: string
  /** "path:<dir>" (shared by the chats of one folder) or "ws:<chatId>" (isolated), as before */
  scopeKey: string
  cwd: string
  /** New output from the shell */
  onOutput?: () => void
}

/**
 * In the web build a terminal is a shell on the server for whoever holds the browser, so it is off until the owner turns it
 * on for this device (the device's role: area «Терминал», Настройки → Устройства). The server refuses the calls anyway;
 * this only says why instead of showing a terminal that fails. Everywhere else (Mac app) it is always allowed.
 */
export function useTerminalAllowed(): boolean {
  const web = isWebBuild()
  const me = trpc.runtimeTarget.access.me.useQuery(undefined, { enabled: web, retry: false, staleTime: 20_000, refetchInterval: 30_000, refetchOnWindowFocus: true })
  if (!web) return true
  const permissions = (me.data as { permissions?: { areas?: { terminal?: string } } | null } | undefined)?.permissions
  // While the answer is on its way (or the server is older and has no such call) the owner's rights are assumed: the server decides.
  if (!permissions?.areas) return true
  return permissions.areas.terminal === "full"
}

/** «Терминал»: the session tabs and the xterm. It lives in the «Терминал» section of the right dock. */
export const TerminalTab = memo(function TerminalTab({ chatId, scopeKey, cwd, onOutput }: TerminalTabProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const t = useT()
  const allowed = useTerminalAllowed()
  // «Открыть терминал» puts the cursor in the xterm
  useFocusOnRequest("terminal", rootRef, { selector: ".xterm-helper-textarea", chatId })
  if (!allowed) {
    return (
      <div ref={rootRef} tabIndex={-1} data-testid="terminal-web-off" className="flex h-full min-h-0 flex-col items-center justify-center gap-1 px-6 text-center outline-none">
        <p className="text-body font-medium text-foreground">{t("shell.terminal.webOffTitle")}</p>
        <p className="text-meta text-muted-foreground">{t("shell.terminal.webOffHint")}</p>
      </div>
    )
  }
  return (
    <div ref={rootRef} tabIndex={-1} className="h-full min-h-0 outline-none">
      <TerminalBody chatId={chatId} scopeKey={scopeKey} cwd={cwd} workspaceId={chatId} onOutput={onOutput} />
    </div>
  )
})

/** «+ Новый терминал» in the section header; `onCreated` expands the section so the new session is seen. */
export function TerminalSectionActions({ scopeKey, onCreated }: { scopeKey: string; onCreated?: () => void }) {
  const t = useT()
  const create = useCreateTerminal(scopeKey)
  if (!useTerminalAllowed()) return null
  return (
    <IconAction
      label={t("shell.terminal.new")}
      size="sm"
      side="bottom"
      onClick={() => {
        create()
        onCreated?.()
      }}
    >
      <TerminalNew />
    </IconAction>
  )
}
