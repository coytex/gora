import { Suspense, useCallback, useState, type ComponentType, type ReactNode } from "react"
import { trpcClient } from "../../lib/trpc"
import { useT } from "../../lib/i18n"
import type { Placement } from "../../../shared/onboarding"
import { Choices, H1, More, Primary, Second, Sub, Under } from "./wizard-ui"
import { useShellMeta } from "./wizard-shell"
import { JoinDiagram, OwnerCode } from "./wizard-visuals"
import { ConnectExisting } from "./connect-existing"
import type { ServerInstallerProps, ServerInstallerResult } from "./server-installer-contract"

/**
 * The installer of the server screens 4a-4f lives in the parallel branch feat/server-installer, as
 * `src/renderer/features/server-installer/index.ts(x)` exporting `ServerInstaller` (see the contract file).
 * It is found at build time: with no such module the glob is empty and the step shows an honest placeholder,
 * so neither branch has to merge first.
 */
const installerModules = import.meta.glob<{ ServerInstaller?: ComponentType<ServerInstallerProps> }>("../server-installer/index.{ts,tsx}", { eager: true })

export function findServerInstaller(modules: Record<string, { ServerInstaller?: ComponentType<ServerInstallerProps> }> = installerModules): ComponentType<ServerInstallerProps> | null {
  for (const module of Object.values(modules)) if (module?.ServerInstaller) return module.ServerInstaller
  return null
}

export interface ServerStepProps {
  placement: Extract<Placement, "rent" | "own" | "existing">
  audience: "solo" | "team"
  /** The wizard writes its own next step first, then the app may restart into the server target. */
  onInstalled: (result: ServerInstallerResult) => void
  onSwitchToLocal: () => void
  /** The installer's first screen leads out of the server step with this (one step back in the wizard). */
  onBack?: () => void
  onUseExisting?: () => void
  Installer?: ComponentType<ServerInstallerProps> | null
}

export function ServerStep({ placement, audience, onInstalled, onSwitchToLocal, onBack, onUseExisting, Installer = findServerInstaller() }: ServerStepProps) {
  const t = useT()
  const restart = useCallback(() => { void trpcClient.runtimeTarget.restart.mutate() }, [])
  if (placement === "existing") {
    // Same order as the installer: the wizard writes its own next step first, then the app restarts into the server target.
    return <JoinFlow onBack={onBack} onConnected={(result) => { onInstalled({ connected: true, restartRequired: result.restartRequired }); if (result.restartRequired) restart() }} />
  }
  if (Installer) {
    // The real installer (feat/server-installer) takes {onDone, onCancel}, the contract names {onFinished, onBack}: pass both.
    // The real one restarts the app itself before onDone, so the wizard must not restart a second time.
    const back = onBack ?? onSwitchToLocal
    const Any = Installer as ComponentType<ServerInstallerProps & { onDone: () => void; onCancel: () => void; footer?: ReactNode }>
    return (
      <Suspense fallback={null}>
        <Any
          mode={placement}
          audience={audience}
          onBack={back}
          onCancel={back}
          embedded
          onSwitchToLocal={onSwitchToLocal}
          onFinished={(result) => { onInstalled(result); if (result.restartRequired) restart() }}
          onDone={() => onInstalled({ connected: true, restartRequired: false })}
        />
      </Suspense>
    )
  }
  return <Missing placement={placement} onSwitchToLocal={onSwitchToLocal} onUseExisting={onUseExisting} onBack={onBack} />
}

function Missing({ placement, onSwitchToLocal, onUseExisting, onBack }: { placement: "rent" | "own"; onSwitchToLocal: () => void; onUseExisting?: () => void; onBack?: () => void }) {
  const t = useT()
  useShellMeta({ id: "missing", path: "main", step: 2, p: 0.33, artKey: "missing", back: Boolean(onBack) }, { onBack })
  return (
    <div data-server-installer="missing">
      <H1>{t(placement === "rent" ? "onboarding.server.rentTitle" : "onboarding.server.ownTitle")}</H1>
      <Sub>{t("onboarding.server.unavailableTitle")}. {t("onboarding.server.unavailableHint")}</Sub>
      <div className="flex flex-col gap-2">
        <Primary icon={null} onClick={onSwitchToLocal}>{t("onboarding.server.useLocal")}</Primary>
        {onUseExisting && <Second onClick={onUseExisting}>{t("onboarding.server.useExisting")}</Second>}
      </div>
    </div>
  )
}

/**
 * «Вас пригласили или сервер Gora уже есть»: first what the person has (an invitation or their own server), then the
 * address and code. Nothing is installed on this path, the connection form is the app's own.
 */
function JoinFlow({ onBack, onConnected }: { onBack?: () => void; onConnected: (result: { restartRequired: boolean }) => void }) {
  const t = useT()
  const [how, setHow] = useState<"invite" | "server">("server")
  const [phase, setPhase] = useState<"how" | "connect">("how")
  useShellMeta(
    phase === "how"
      ? { id: "join", path: "join", step: 1, p: 0.5, say: t("onboarding.join.say"), artKey: "join", back: Boolean(onBack) }
      : { id: "join-connect", path: "join", step: 1, p: 1, say: t("onboarding.server.existingSay"), artKey: "owner-code", back: true },
    phase === "how"
      ? { art: () => <JoinDiagram />, onBack }
      : { art: () => <OwnerCode />, onBack: () => setPhase("how") },
  )
  if (phase === "how") {
    return (
      <div>
        <H1>{t("onboarding.join.title")}</H1>
        <Sub>{t("onboarding.join.sub")}</Sub>
        <Choices<"invite" | "server">
          label={t("onboarding.join.title")}
          value={how}
          onChange={setHow}
          options={[
            { value: "invite", title: t("onboarding.join.invite"), desc: t("onboarding.join.inviteHint") },
            { value: "server", title: t("onboarding.join.server"), desc: t("onboarding.join.serverHint") },
          ]}
        />
        <Primary onClick={() => setPhase("connect")}>{t("onboarding.continue")}</Primary>
      </div>
    )
  }
  return (
    <div>
      <H1>{t("onboarding.server.existingTitle")}</H1>
      <Sub>{how === "invite" ? t("onboarding.server.existingHintInvite") : t("onboarding.server.existingHint")}</Sub>
      <ConnectExisting onConnected={onConnected} />
      <Under>{t("onboarding.server.existingAfter")}</Under>
      <More title={t("onboarding.server.migrateTitle")}><p>{t("onboarding.server.migrate")}</p></More>
    </div>
  )
}
