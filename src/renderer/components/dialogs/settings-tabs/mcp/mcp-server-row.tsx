import { ChevronRight, Pencil } from "../../../../icons/gora"
import { AnimatePresence, motion } from "motion/react"
import { Button } from "../../../ui/button"
import { Switch } from "../../../ui/switch"
import { cn } from "../../../../lib/utils"
import type { McpServer } from "./types"
import { useT, translate } from "../../../../lib/i18n"

function StatusDot({ status }: { status: string }) {
  switch (status) {
    case "connected":
      return <span className="w-2 h-2 rounded-full bg-green-500 shrink-0" />
    case "failed":
      return <span className="w-2 h-2 rounded-full bg-red-500 shrink-0" />
    case "needs-auth":
      return <span className="w-2 h-2 rounded-full bg-yellow-500 shrink-0" />
    case "pending":
      return <span className="w-2 h-2 rounded-full bg-blue-500 shrink-0" />
    case "disabled":
      return <span className="w-2 h-2 rounded-full bg-muted-foreground/30 shrink-0" />
    default:
      return <span className="w-2 h-2 rounded-full bg-muted-foreground/50 shrink-0" />
  }
}

function getStatusText(status: string): string {
  switch (status) {
    case "connected":
      return translate("settingsAgents.shared.mcpStatus.connected")
    case "failed":
      return translate("settingsAgents.shared.mcpStatus.failed")
    case "unavailable":
      return translate("settingsAgents.shared.mcpStatus.unavailable")
    case "runtime-check-required":
      return translate("settingsAgents.shared.mcpStatus.runtimeCheckRequired")
    case "mac-path-missing":
      return translate("settingsAgents.shared.mcpStatus.macPathMissing")
    case "needs-auth":
      return translate("settingsAgents.shared.mcpStatus.needsAuth")
    case "pending":
      return translate("settingsAgents.shared.mcpStatus.pending")
    case "disconnected":
      return translate("settingsAgents.shared.mcpStatus.disconnected")
    case "disabled":
      return translate("settingsAgents.shared.mcpStatus.disabled")
    default:
      return status
  }
}

interface McpServerRowProps {
  server: McpServer
  isExpanded: boolean
  onToggle: () => void
  onAuth?: () => void
  onEdit?: () => void
  onToggleEnabled?: (enabled: boolean) => void
  isEditable?: boolean
  showToggle?: boolean
}

export function McpServerRow({
  server,
  isExpanded,
  onToggle,
  onAuth,
  onEdit,
  onToggleEnabled,
  isEditable = true,
  showToggle = false,
}: McpServerRowProps) {
  const t = useT()
  const isConnected = server.status === "connected"
  const hasTools = server.tools.length > 0
  const isDisabled = server.status === "disabled"

  return (
    <div className="rounded-lg border border-border bg-background overflow-hidden">
      {/* Header row */}
      <button
        onClick={onToggle}
        className="w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-muted/50 transition-colors cursor-pointer"
      >
        <ChevronRight
          className={cn(
            "h-4 w-4 text-muted-foreground shrink-0 transition-transform duration-200",
            isExpanded && "rotate-90",
          )}
        />
        <StatusDot status={server.status} />
        <div className="flex-1 min-w-0">
          <span className="text-caption font-medium text-foreground truncate block">
            {server.name}
          </span>
          {server.serverInfo?.version && (
            <span className="text-meta text-muted-foreground">
              v{server.serverInfo.version}
            </span>
          )}
        </div>
        <span className="text-meta text-muted-foreground shrink-0">
          {isConnected && hasTools
            ? t("settingsAgents.mcpRow.tools", { count: server.tools.length })
            : getStatusText(server.status)}
        </span>
        {server.needsAuth && onAuth && (
          <Button
            variant="secondary"
            size="sm"
            className="h-6 px-2 text-meta shrink-0"
            onClick={(e) => {
              e.stopPropagation()
              onAuth()
            }}
          >
            {t("settingsAgents.mcpRow.auth")}
          </Button>
        )}
        {isEditable && onEdit && (
          <Button
            variant="ghost"
            size="sm"
            className="h-6 w-6 p-0 shrink-0"
            onClick={(e) => {
              e.stopPropagation()
              onEdit()
            }}
          >
            <Pencil className="h-3 w-3 text-muted-foreground" />
          </Button>
        )}
        {showToggle && onToggleEnabled && (
          <Switch
            checked={!isDisabled}
            onCheckedChange={(checked) => {
              onToggleEnabled(checked)
            }}
            onClick={(e) => e.stopPropagation()}
            className="shrink-0"
          />
        )}
      </button>

      {/* Expanded tools list */}
      <AnimatePresence initial={false}>
        {isExpanded && hasTools && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15, ease: "easeOut" }}
          >
            <div className="px-3 pb-2 pt-1">
              <div className="border-t border-border pt-2">
                <p className="text-meta font-medium text-muted-foreground mb-1">
                  {t("settingsAgents.mcpRow.toolsTitle")}
                </p>
                <div className="flex flex-wrap gap-1">
                  {server.tools.map((tool) => {
                    const toolName = typeof tool === "string" ? tool : tool.name
                    return (
                      <span
                        key={toolName}
                        className="inline-flex h-5 items-center text-meta font-mono px-2 rounded-sm bg-muted text-muted-foreground"
                      >
                        {toolName}
                      </span>
                    )
                  })}
                </div>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Error display */}
      <AnimatePresence initial={false}>
        {isExpanded && server.error && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15, ease: "easeOut" }}
          >
            <div className="px-3 pb-2">
              <div className="rounded-md border border-red-500/20 bg-red-500/5 px-2 py-2">
                <p className="text-meta text-red-400 font-mono break-all">
                  {server.error}
                </p>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

export { StatusDot, getStatusText }
