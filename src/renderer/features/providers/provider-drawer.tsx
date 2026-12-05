import * as DialogPrimitive from "@radix-ui/react-dialog"
import type { ReactNode } from "react"
import type { ProviderRow } from "../../../shared/provider-rows"
import { ArrowUpRight, Loader2, X } from "../../icons/gora"
import { AgentsModelsTab } from "../../components/dialogs/settings-tabs/agents-models-tab"
import { useT } from "../../lib/i18n"
import { trpc } from "../../lib/trpc"
import { cn } from "../../lib/utils"
import { CompatibleProviderDrawer } from "./compatible-provider-drawer"
import { ProviderStatus, type ProviderTone } from "./provider-card"
import { providerTile, viaText } from "./provider-visuals"
import { ClaudeCard, CodexCard, CursorCard, CustomAgentCard, KimiCard, OpenRouterCard, useProvidersOverview } from "./providers-panel"

export const STATUS_TONE: Record<ProviderRow["status"], ProviderTone> = { ok: "ok", attention: "warn", off: "off", down: "warn", disabled: "off" }

/** A panel docked to the right edge: the provider's own settings, over a dimmed page. */
export function ProviderDrawerShell({ open, onOpenChange, title, subtitle, tile, status, footer, children }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  subtitle?: string
  tile: { icon: ReactNode; className: string }
  status?: ReactNode
  footer?: ReactNode
  children: ReactNode
}) {
  const t = useT()
  return <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/20 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0" />
      <DialogPrimitive.Content
        aria-describedby={undefined}
        data-provider-drawer
        className={cn(
          "fixed inset-y-0 right-0 z-50 flex w-[460px] max-w-full flex-col border-l border-hairline-strong bg-background shadow-xl outline-none",
          "duration-200 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:slide-out-to-right data-[state=open]:slide-in-from-right",
        )}
      >
        <header className="flex items-center gap-3 border-b border-hairline px-4 py-3">
          <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-md", tile.className)}>{tile.icon}</span>
          <div className="min-w-0 flex-1">
            <DialogPrimitive.Title className="truncate text-caption font-semibold">{title}</DialogPrimitive.Title>
            {subtitle && <div className="truncate text-meta text-muted-foreground">{subtitle}</div>}
          </div>
          {status}
          <DialogPrimitive.Close className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground" aria-label={t("providersPage.actions.close")}><X className="size-4" /></DialogPrimitive.Close>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">{children}</div>
        {footer && <footer className="border-t border-hairline px-4 py-2.5">{footer}</footer>}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  </DialogPrimitive.Root>
}

const PURPOSES = ["hub", "tasks", "voice", "oneshot"] as const

/** What the drawer's provider is used for, linking to «Модели» where that is chosen. */
export function UsedForFooter({ row, onOpenModels }: { row: ProviderRow; onOpenModels: () => void }) {
  const t = useT()
  return <div className="flex items-center justify-between gap-3 text-meta">
    <span className="min-w-0 truncate text-muted-foreground">
      {row.usedFor.length
        ? <>{t("providersPage.drawer.usedFor")}: <span className="text-foreground">{PURPOSES.filter(p => row.usedFor.includes(p)).map(p => t(`providersPage.usedFor.${p}`)).join(", ")}</span></>
        : t("providersPage.drawer.notUsed")}
    </span>
    <button type="button" onClick={onOpenModels} className="inline-flex shrink-0 items-center gap-1 text-muted-foreground hover:text-foreground">{t("providersPage.usedFor.open")}<ArrowUpRight className="size-3" /></button>
  </div>
}

/** The drawer of one row: built-in providers reuse their existing cards, compatible ones get the model checklist. */
export function ProviderDrawer({ row, onClose, onOpenModels }: { row: ProviderRow | null; onClose: () => void; onOpenModels: () => void }) {
  const t = useT()
  if (!row) return null
  return <DrawerBody key={row.id} row={row} open onClose={onClose} onOpenModels={onOpenModels} t={t} />
}

function DrawerBody({ row, open, onClose, onOpenModels, t }: { row: ProviderRow; open: boolean; onClose: () => void; onOpenModels: () => void; t: ReturnType<typeof useT> }) {
  const overview = useProvidersOverview()
  const compatible = trpc.openaiCompatible.list.useQuery(undefined, { enabled: row.kind === "compatible" })
  const tile = providerTile(row)
  const provider = row.kind === "compatible" ? compatible.data?.find(item => item.id === row.id) : undefined
  const data = overview.data
  let body: ReactNode
  if (row.kind === "compatible") body = provider ? <CompatibleProviderDrawer provider={provider} onClosed={onClose} /> : <Loading />
  else if (!data) body = <Loading />
  else if (row.kind === "claude") body = <div className="space-y-5">
    <ClaudeCard overview={data} bare />
    {data.claude.hasSubscription && <section className="space-y-2"><h3 className="text-meta font-medium text-muted-foreground">{t("providersPage.drawer.accounts")}</h3><AgentsModelsTab section="accounts" embedded /></section>}
  </div>
  else if (row.kind === "codex") body = <CodexCard overview={data} bare />
  else if (row.kind === "kimi") body = <KimiCard overview={data} bare />
  else if (row.kind === "cursor") body = <CursorCard overview={data} bare />
  else {
    const agent = data.customAgents.find(item => item.providerId === row.id)
    body = agent ? <CustomAgentCard agent={agent} bare /> : null
  }
  return <ProviderDrawerShell
    open={open} onOpenChange={next => { if (!next) onClose() }}
    title={row.name} subtitle={viaText(row)} tile={tile}
    status={<ProviderStatus tone={STATUS_TONE[row.status]}>{t(`providersPage.status.${row.status}`)}</ProviderStatus>}
    footer={row.kind !== "acp" ? <UsedForFooter row={row} onOpenModels={onOpenModels} /> : undefined}
  >{body}</ProviderDrawerShell>
}

function Loading() {
  const t = useT()
  return <div className="flex items-center gap-2 py-6 text-meta text-muted-foreground"><Loader2 className="size-4 animate-spin" />{t("providersPage.loading")}</div>
}

/** Advanced: the legacy OpenRouter slot, shown only while it holds a key (the add dialog covers OpenRouter now). */
export function LegacyOpenRouter() {
  const overview = useProvidersOverview()
  if (!overview.data?.openRouter.connected) return null
  return <OpenRouterCard overview={overview.data} />
}
