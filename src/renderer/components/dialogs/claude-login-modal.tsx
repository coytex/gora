"use client"

import { useAtom, useSetAtom } from "jotai"
import { X } from "../../icons/gora"
import { useEffect, useRef } from "react"
import { pendingAuthRetryMessageAtom } from "../../features/agents/atoms"
import { LoginSessionPanel } from "../../features/providers/login-session-panel"
import { useProviderCopy } from "../../features/providers/runtime-copy"
import { useLoginSession } from "../../features/providers/use-login-session"
import {
  agentsLoginModalOpenAtom,
  agentsSettingsDialogActiveTabAtom,
  agentsSettingsDialogOpenAtom,
  anthropicOnboardingCompletedAtom,
  type SettingsTab,
} from "../../lib/atoms"
import { useT } from "../../lib/i18n"
import { appStore } from "../../lib/jotai-store"
import { trpc } from "../../lib/trpc"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
} from "../ui/alert-dialog"
import { Button } from "../ui/button"
import { ClaudeCodeIcon, IconSpinner } from "../ui/icons"
import { Logo } from "../ui/logo"

type ClaudeLoginModalProps = {
  hideCustomModelSettingsLink?: boolean
  autoStartAuth?: boolean
}

/**
 * Claude subscription sign-in, run in-app through `claude setup-token` in a
 * hidden terminal. Opened when a chat hits a Claude auth error or from
 * Settings when adding another account.
 */
export function ClaudeLoginModal({
  hideCustomModelSettingsLink = false,
  autoStartAuth = false,
}: ClaudeLoginModalProps) {
  const t = useT()
  const [open, setOpen] = useAtom(agentsLoginModalOpenAtom)
  const setAnthropicOnboardingCompleted = useSetAtom(anthropicOnboardingCompletedAtom)
  const setSettingsOpen = useSetAtom(agentsSettingsDialogOpenAtom)
  const setSettingsActiveTab = useSetAtom(agentsSettingsDialogActiveTabAtom)
  const startLogin = trpc.providerConnect.startClaudeLogin.useMutation()
  const copy = useProviderCopy()
  const didAutoStartForOpenRef = useRef(false)

  const login = useLoginSession({
    onSuccess: () => {
      const pending = appStore.get(pendingAuthRetryMessageAtom)
      if (pending && pending.provider === "claude-code") {
        appStore.set(pendingAuthRetryMessageAtom, { ...pending, readyToRetry: true })
      }
      setAnthropicOnboardingCompleted(true)
      setOpen(false)
    },
  })

  const clearPendingRetry = () => {
    const pending = appStore.get(pendingAuthRetryMessageAtom)
    if (pending && pending.provider === "claude-code" && !pending.readyToRetry) {
      appStore.set(pendingAuthRetryMessageAtom, null)
    }
  }

  const start = () => void login.start(() => startLogin.mutateAsync())

  useEffect(() => {
    if (!open) {
      if (login.running) void login.cancel()
      login.reset()
      didAutoStartForOpenRef.current = false
      return
    }
    if (autoStartAuth && !didAutoStartForOpenRef.current) {
      didAutoStartForOpenRef.current = true
      start()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, autoStartAuth])

  const handleOpenChange = (next: boolean) => {
    if (!next) clearPendingRetry()
    setOpen(next)
  }

  const openProviderSettings = () => {
    clearPendingRetry()
    setSettingsActiveTab("providers" as SettingsTab)
    setSettingsOpen(true)
    setOpen(false)
  }

  return (
    <AlertDialog open={open} onOpenChange={handleOpenChange}>
      <AlertDialogContent className="w-[400px] p-6">
        <AlertDialogCancel className="absolute right-4 top-4 h-6 w-6 p-0 border-0 bg-transparent text-muted-foreground hover:bg-muted hover:text-foreground rounded-sm">
          <X className="h-4 w-4" />
          <span className="sr-only">{t("common.close")}</span>
        </AlertDialogCancel>

        <div className="space-y-6">
          <div className="text-center space-y-4">
            <div className="flex items-center justify-center gap-2 p-2 mx-auto w-max rounded-full border border-hairline">
              <div className="w-10 h-10 rounded-full bg-primary flex items-center justify-center">
                <Logo className="w-4 h-4" fill="white" />
              </div>
              <div className="w-10 h-10 rounded-full bg-[#D97757] flex items-center justify-center">
                <ClaudeCodeIcon className="w-6 h-6 text-white" />
              </div>
            </div>
            <div className="space-y-1">
              <h1 className="text-lead font-medium">{t("settingsGeneral.claudeLogin.title")}</h1>
              <p className="text-body text-muted-foreground">{copy.claudeModalSubtitle}</p>
            </div>
          </div>

          {!login.session && (
            <Button onClick={start} className="w-full" disabled={login.starting}>
              {login.starting ? <IconSpinner className="h-4 w-4" /> : t("settingsGeneral.claudeLogin.signIn")}
            </Button>
          )}

          <LoginSessionPanel
            controller={login}
            runningHint={copy.claudeRunningHint}
            codePrompt={t("settingsGeneral.claudeLogin.codePrompt")}
            codePlaceholder={t("settingsGeneral.claudeLogin.codePlaceholder")}
            successText={t("settingsGeneral.claudeLogin.connected")}
            onRetry={start}
          />

          {!hideCustomModelSettingsLink && (
            <div className="text-center">
              <button
                type="button"
                onClick={openProviderSettings}
                className="text-meta text-muted-foreground underline underline-offset-4 transition-colors hover:text-foreground"
              >
                {t("settingsGeneral.claudeLogin.useApiKey")}
              </button>
            </div>
          )}
        </div>
      </AlertDialogContent>
    </AlertDialog>
  )
}
