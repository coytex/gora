"use client"

import { useEffect, useState } from "react"
import { Button } from "./ui/button"
import { AlertCircle, LoaderCircle, WifiOff } from "../icons/gora"
import { cn } from "../lib/utils"
import { trpc } from "../lib/trpc"
import { currentLocale, translate, useLocale, useT } from "../lib/i18n"
import { catalogs } from "../../shared/i18n/catalogs"
import { createTranslator, type Locale, type Params } from "../../shared/i18n"
import type { RuntimeTargetStatus } from "../lib/runtime-target"
import { clearTranscriptCache } from "../features/agents/lib/transcript-lifecycle"

/**
 * Shown while the configured Gora server cannot be used (server-runtime slice
 * S10). Honest about what the app does meanwhile: it does not bootstrap a
 * local profile, does not create replacement chats and does not run agents on
 * this Mac; unsent drafts stay in this profile's storage.
 *
 * The screen follows the interface language. The `Line` pairs below carry both
 * languages for the Settings runtime tab and the transferred-profile screen,
 * which pick one or render both; each half comes from the language packs.
 */

export type Line = { ru: string; en: string }

const translateIn = createTranslator(catalogs)
/** A key rendered in both languages. */
export const bothLangs = (key: string, params?: Params): Line => ({ ru: translateIn("ru", key, params), en: translateIn("en", key, params) })
/** The half of `line` in `locale` (the current language by default). */
export const pickLine = (line: Line, locale: Locale = currentLocale()) => (locale === "en" ? line.en : line.ru)

export function describeRuntimeStatus(target: RuntimeTargetStatus | null): Line {
  if (!target) {
    return bothLangs("core.serverOffline.status.unknown")
  }
  switch (target.status) {
    case "connecting":
      return bothLangs("core.serverOffline.status.connecting")
    case "offline":
      return target.reconnect?.restarting
        ? bothLangs("core.serverOffline.status.restarting")
        : bothLangs("core.serverOffline.status.unreachable")
    case "unauthenticated":
      return bothLangs("core.serverOffline.status.unauthenticated")
    case "version-mismatch":
      return bothLangs("core.serverOffline.status.versionMismatch")
    case "connected":
      return bothLangs("core.serverOffline.status.connected")
    case "local":
      return bothLangs("core.serverOffline.status.local")
  }
}

export function describeTunnel(target: RuntimeTargetStatus): string | null {
  const tunnel = target.tunnel
  if (!tunnel) return null
  switch (tunnel.status) {
    case "stopped":
      return translate("core.serverOffline.tunnel.stopped")
    case "starting":
      return translate("core.serverOffline.tunnel.starting", { attempt: tunnel.attempt })
    case "up":
      return translate("core.serverOffline.tunnel.up", { port: String(tunnel.localPort) })
    case "reconnecting":
      return translate("core.serverOffline.tunnel.reconnecting", { seconds: Math.round(tunnel.delayMs / 1000), attempt: tunnel.attempt })
        + (tunnel.lastError ? ` — ${tunnel.lastError}` : "")
    case "failed":
      return translate("core.serverOffline.tunnel.failed", { message: tunnel.message })
  }
}

/** The automatic re-probe line, e.g. "Reconnecting automatically in 4s (attempt 3)". */
export function describeAutoReconnect(target: RuntimeTargetStatus | null, now: number): Line | null {
  const reconnect = target?.status === "offline" ? target.reconnect : null
  if (!reconnect) return null
  if (reconnect.nextAttemptAt === null) return bothLangs("core.serverOffline.autoReconnect.checking")
  const seconds = Math.max(0, Math.ceil((reconnect.nextAttemptAt - now) / 1000))
  return bothLangs(reconnect.attempt > 0 ? "core.serverOffline.autoReconnect.inSecondsAttempt" : "core.serverOffline.autoReconnect.inSeconds", { seconds, attempt: reconnect.attempt + 1 })
}

/** Russian first with English beneath; in the English interface just English. */
export function Bilingual({ line, className }: { line: Line; className?: string }) {
  const locale = useLocale()
  return (
    <div className={className}>
      {locale === "ru" && <div>{line.ru}</div>}
      <div className="text-muted-foreground">{line.en}</div>
    </div>
  )
}

export function ServerOfflineScreen({
  target,
  overlay = false,
}: {
  target: RuntimeTargetStatus | null
  /** Cover a mounted app (mid-session outage) instead of replacing it. */
  overlay?: boolean
}) {
  const t = useT()
  const locale = useLocale()
  const reconnect = trpc.runtimeTarget.reconnect.useMutation()
  const disconnect = trpc.runtimeTarget.disconnect.useMutation()
  const restart = trpc.runtimeTarget.restart.useMutation()
  const [confirmLocal, setConfirmLocal] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  const status = describeRuntimeStatus(target)
  const restarting = target?.status === "offline" && !!target.reconnect?.restarting
  const connecting = target?.status === "connecting" || reconnect.isPending
  const [now, setNow] = useState(() => Date.now())
  const autoReconnect = describeAutoReconnect(target, now)
  useEffect(() => {
    if (!target?.reconnect) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [target?.reconnect])
  const switchingPending = disconnect.isPending || restart.isPending
  // `disconnect` already persisted the local target: only the relaunch is left.
  const localConfigured = !!target && target.restartRequired && target.configured.kind === "local"
  const tunnelLine = target ? describeTunnel(target) : null

  const switchToLocal = async () => {
    setActionError(null)
    try {
      if (!localConfigured) await disconnect.mutateAsync()
      // Leaving this server: what it showed here is not kept.
      await clearTranscriptCache()
      await restart.mutateAsync()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error))
    }
  }

  const handleReconnect = () => {
    setActionError(null)
    reconnect.mutate(undefined, {
      onError: (error) => setActionError(error.message),
    })
  }

  // Status glyph from the Gora set, no badge circle: a spinner only while a
  // connection attempt is actually running.
  const StatusIcon = connecting || restarting ? LoaderCircle : target?.status === "offline" ? WifiOff : AlertCircle

  return (
    <div
      role={overlay ? "dialog" : undefined}
      aria-modal={overlay ? true : undefined}
      aria-live="polite"
      data-server-offline-screen
      className={
        overlay
          ? "fixed inset-0 z-[200] flex items-center justify-center overflow-y-auto bg-background/95 backdrop-blur-sm select-none"
          : "h-screen w-screen overflow-y-auto bg-background select-none"
      }
    >
      <div
        className="fixed top-0 left-0 right-0 h-10 z-10"
        style={{ WebkitAppRegion: "drag" } as React.CSSProperties}
      />
      <div className="mx-auto flex min-h-full w-full max-w-[480px] flex-col justify-center gap-5 px-6 pb-10 pt-16">
        <div className="space-y-2 text-center">
          <StatusIcon
            className={cn("mx-auto size-5 text-muted-foreground", (connecting || restarting) && "animate-spin")}
            aria-hidden
          />
          <div className="text-lead font-medium text-foreground">{pickLine(status, locale)}</div>
          {autoReconnect && <div className="text-meta text-muted-foreground">{pickLine(autoReconnect, locale)}</div>}
        </div>

        <p className="text-body text-center text-ink-secondary">
          {t("core.serverOffline.notice")}
        </p>

        {target && target.kind === "server" && (
          <div className="rounded-lg border border-hairline bg-muted/40 px-3 py-2 text-meta font-mono break-all text-muted-foreground">
            <div>{t("core.serverOffline.server", { id: target.serverId ?? "—" })}</div>
            <div>{t("core.serverOffline.profile", { id: target.profileId ?? "—" })}</div>
            {target.sshHost && <div>ssh: {target.sshHost}</div>}
            {target.baseUrl && <div>url: {target.baseUrl}</div>}
            {tunnelLine && <div>{t("core.serverOffline.tunnelLine", { status: tunnelLine })}</div>}
            {target.lastError && <div className="text-negative">{target.lastError}</div>}
          </div>
        )}

        {actionError && (
          <div role="alert" className="text-meta text-negative text-center break-all">
            {actionError}
          </div>
        )}

        <div className="flex flex-col gap-2">
          <Button
            className="h-9 w-full"
            disabled={connecting || switchingPending || !target}
            onClick={handleReconnect}
          >
            {connecting ? t("core.serverOffline.connecting") : t("core.serverOffline.reconnect")}
          </Button>

          {localConfigured ? (
            <Button variant="outline" className="h-9 w-full" disabled={switchingPending} onClick={() => void switchToLocal()}>
              {switchingPending ? t("core.serverOffline.restarting") : t("core.serverOffline.restartLocal")}
            </Button>
          ) : !confirmLocal ? (
            <Button
              variant="outline"
              className="h-9 w-full"
              disabled={switchingPending || !target}
              onClick={() => setConfirmLocal(true)}
            >
              {t("core.serverOffline.workLocally")}
            </Button>
          ) : (
            <div className="rounded-lg border border-hairline p-3 space-y-3">
              <p className="text-meta text-ink-secondary">
                {t("core.serverOffline.confirmLocal")}
              </p>
              <div className="flex gap-2">
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={switchingPending}
                  onClick={() => void switchToLocal()}
                >
                  {switchingPending ? t("core.serverOffline.restarting") : t("core.serverOffline.disconnectAndRestart")}
                </Button>
                <Button variant="ghost" size="sm" disabled={switchingPending} onClick={() => setConfirmLocal(false)}>
                  {t("common.cancel")}
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
