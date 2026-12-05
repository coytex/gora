"use client"

import { useAtom, useSetAtom } from "jotai"
import { useState } from "react"
import { ArrowLeft, ArrowRight, X } from "../../icons/gora"
import { Button } from "../../components/ui/button"
import { Logo } from "../../components/ui/logo"
import { lastSelectedAgentIdAtom } from "../agents/atoms"
import { defaultWorkspaceProviderAtom } from "../../lib/atoms"
import { ProvidersPanel } from "../providers/providers-panel"
import { SecretStorageNotice } from "../providers/secret-storage-notice"
import { AgentsServerRuntimeTab } from "../../components/dialogs/settings-tabs/agents-server-runtime-tab"
import { useProviderAvailability } from "../agents/hooks/use-provider-availability"
import { useT } from "../../lib/i18n"
import { getSelectableChatProviderIds, isAgentProviderId } from "../../../shared/provider-policy"
import { StepBar } from "./wizard-shell"
import type { PathId } from "./wizard-steps"
import { isWebBuild } from "../../lib/utils/platform"

/** Set while this page is the last screen of the first-run wizard: the named step bar, «←» and a note for server and team paths. */
export interface ConnectWizardChrome {
  index: number
  total: number
  path: PathId
  onBack: (() => void) | null
  /** Notes under the subtitle (the sign-in happens on the server; API keys suit a team). */
  notes: string[]
}

/**
 * First-run screen: connect one or more AI providers without leaving the app
 * (subscription sign-in, API keys, CLI installs), then continue. The person is never stuck here: they can connect
 * to their Gora server instead (the providers then live there) or skip and connect a provider later in Settings.
 */
export function ConnectProvidersPage({ onContinue, onSkip, wizard }: { onContinue: () => void; onSkip?: () => void; wizard?: ConnectWizardChrome }) {
  const t = useT()
  const availability = useProviderAvailability()
  const [defaultProvider, setDefaultProvider] = useAtom(defaultWorkspaceProviderAtom)
  const setLastSelectedAgentId = useSetAtom(lastSelectedAgentIdAtom)
  const [serverOpen, setServerOpen] = useState(false)
  const available = getSelectableChatProviderIds(availability.data)
  const labels = availability.data?.providers

  const handleContinue = () => {
    // Keep the user's default when it works; otherwise start with a connected one.
    if (!available.includes(defaultProvider)) {
      const first = available[0]
      if (first) {
        if (isAgentProviderId(first)) setDefaultProvider(first)
        setLastSelectedAgentId(first)
      }
    }
    onContinue()
  }

  return (
    <div className="h-screen w-screen overflow-y-auto bg-background select-none">
      <div
        className="fixed top-0 left-0 right-0 h-10 z-10"
        style={{ WebkitAppRegion: "drag" } as React.CSSProperties}
      />
      <div className="mx-auto flex min-h-full w-full max-w-[540px] flex-col px-4 pb-10 pt-16">
        {wizard && (
          <div className="mb-6 flex items-end gap-3">
            {wizard.onBack && (
              <button type="button" aria-label={t("onboarding.back")} title={t("onboarding.back")} onClick={wizard.onBack} className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground">
                <ArrowLeft className="h-4 w-4" />
              </button>
            )}
            <div className="min-w-0 flex-1"><StepBar path={wizard.path} index={wizard.index} /></div>
          </div>
        )}
        <div className="space-y-3 pb-6 text-center">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-primary">
            <Logo className="h-4 w-4" fill="white" />
          </div>
          <div className="space-y-1">
            <h1 className="text-lead font-semibold">{t("providersPage.onboarding.title")}</h1>
            <p className="text-body text-muted-foreground">{t("providersPage.onboarding.subtitle")}</p>
            {wizard?.notes.map((note) => <p key={note} className="text-meta text-muted-foreground">{note}</p>)}
          </div>
        </div>

        <SecretStorageNotice />
        <ProvidersPanel />

        <div className="sticky bottom-0 mt-6 space-y-3 bg-gradient-to-t from-background via-background to-transparent pb-2 pt-4">
          <Button className="h-9 w-full gap-2" disabled={available.length === 0} onClick={handleContinue}>
            {available.length === 0
              ? t("providersPage.onboarding.needProvider")
              : t("providersPage.onboarding.continueWith", { providers: available.map((id) => isAgentProviderId(id) ? labels?.[id]?.label ?? id : availability.data?.openaiCompatible?.find(provider => provider.id === id)?.name ?? id).join(", ") })}
            {available.length > 0 && <ArrowRight className="h-4 w-4" />}
          </Button>
          <div className="space-y-2 text-center">
            {!isWebBuild() && <p className="text-meta text-muted-foreground">{t("providersPage.onboarding.orServer")}</p>}
            <div className="flex flex-wrap justify-center gap-2">
              {!isWebBuild() && <Button type="button" variant="outline" size="sm" onClick={() => setServerOpen(true)}>{t("providersPage.onboarding.connectServer")}</Button>}
              {onSkip && <Button type="button" variant="ghost" size="sm" title={t("providersPage.onboarding.skipHint")} onClick={onSkip}>{t("providersPage.onboarding.skip")}</Button>}
            </div>
          </div>
        </div>
      </div>
      {serverOpen && (
        <div className="fixed inset-0 z-[300] flex items-center justify-center bg-black/60 p-5">
          <section role="dialog" aria-modal="true" aria-label={t("providersPage.onboarding.serverTitle")} className="max-h-[90vh] w-full max-w-2xl overflow-auto rounded-xl border border-hairline bg-background p-6 text-foreground shadow-float select-text">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-lead font-semibold">{t("providersPage.onboarding.serverTitle")}</h2>
              <Button type="button" variant="ghost" size="sm" aria-label={t("providersPage.onboarding.close")} onClick={() => setServerOpen(false)}><X className="h-4 w-4" /></Button>
            </div>
            <AgentsServerRuntimeTab embedded part="connection" />
          </section>
        </div>
      )}
    </div>
  )
}
