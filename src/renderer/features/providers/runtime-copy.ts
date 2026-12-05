import { translate } from "../../lib/i18n"
import { useRuntimeTarget, type RuntimeTargetStatus } from "../../lib/runtime-target"

/**
 * Provider sign-in copy that names WHERE the credential lands and WHERE the
 * CLI must be installed. With a server runtime the CLIs, their logins and
 * Gora's credential store live on the server; the Mac only shows the page and
 * opens the sign-in URL in its browser (providerConnect.openUrl, split).
 * The place stays an identifier; the Russian copy names it «этом Mac» or «сервере».
 */
export type RuntimePlace = "this computer" | "your server"

export function runtimePlace(target: Pick<RuntimeTargetStatus, "kind"> | null | undefined): RuntimePlace {
  return target?.kind === "server" ? "your server" : "this computer"
}

export interface ProviderCopy {
  place: RuntimePlace
  onServer: boolean
  /** InstallSection: the CLI is missing where agents run. */
  notInstalled: (name: string) => string
  claudeSubscriptionHint: string
  claudeModalSubtitle: string
  claudeRunningHint: string
  codexChatgptHint: string
  codexRunningHint: string
  kimiLoginHint: string
  kimiRunningHint: string
  signOutCodex: string
  signOutKimi: string
}

export function providerCopy(target: Pick<RuntimeTargetStatus, "kind"> | null | undefined): ProviderCopy {
  const place = runtimePlace(target)
  const onServer = place === "your server"
  const where = translate(onServer ? "settingsGeneral.runtimeCopy.whereServer" : "settingsGeneral.runtimeCopy.whereMac")
  const tr = (key: string, params?: Record<string, string>) => translate(`settingsGeneral.runtimeCopy.${key}`, params)
  return {
    place,
    onServer,
    notInstalled: (name) => tr("notInstalled", { name, where }),
    claudeSubscriptionHint: tr(onServer ? "claudeSubscriptionHintServer" : "claudeSubscriptionHintMac"),
    claudeModalSubtitle: tr(onServer ? "claudeModalSubtitleServer" : "claudeModalSubtitleMac"),
    claudeRunningHint: tr(onServer ? "claudeRunningHintServer" : "claudeRunningHintMac"),
    codexChatgptHint: tr("codexChatgptHint", { where }),
    codexRunningHint: tr("codexRunningHint"),
    kimiLoginHint: tr("kimiLoginHint", { where }),
    kimiRunningHint: tr("kimiRunningHint"),
    signOutCodex: tr("signOutCodex", { where }),
    signOutKimi: tr("signOutKimi", { where }),
  }
}

export function useProviderCopy(): ProviderCopy {
  return providerCopy(useRuntimeTarget().target)
}
