import { useMemo, useSyncExternalStore } from "react"
import { trpcClient } from "../../lib/trpc"
import { useT } from "../../lib/i18n"
import { createRuntimeTabController, type RuntimeTabApi } from "../../components/dialogs/settings-tabs/server-runtime-controller"
import { Field, Primary, TextInput } from "./wizard-ui"

const SAMPLE_HOST = "203.0.113.10"
const notHere = async (): Promise<never> => { throw new Error("not available in the first-run wizard") }

/**
 * «Подключение к серверу Gora» for a person who has a server already (an invitation, or their own): the address and
 * the one-time code of the owner, two fields and one button, drawn with the wizard's own pieces. It makes the same call
 * as Settings → Server (`runtimeTarget.connect`, through the same controller and its validation); the old settings tab
 * stays in Settings only.
 */
export function ConnectExisting({ onConnected }: { onConnected: (result: { restartRequired: boolean }) => void }) {
  const t = useT()
  const controller = useMemo(() => {
    const api: RuntimeTabApi = {
      connect: (input) => trpcClient.runtimeTarget.connect.mutate(input),
      disconnect: notHere, reconnect: notHere, restart: notHere, listDevices: notHere, revokeDevice: notHere,
    }
    return createRuntimeTabController(api)
  }, [])
  const state = useSyncExternalStore(controller.subscribe, controller.getState, controller.getState)
  const pending = state.connect.status === "pending"
  const connected = state.connect.status === "done"
  const error = state.connect.error
  const hostError = error?.kind === "validation" && error.code === "host-required" ? t("onboarding.server.connectHostRequired") : undefined
  const codeError = error?.kind === "validation" && error.code === "code-required" ? t("onboarding.server.connectCodeRequired")
    : error?.kind === "request" ? t("onboarding.server.connectFailed", { message: error.message }) : undefined
  const submit = async () => {
    if (!(await controller.submitConnect())) return
    onConnected({ restartRequired: controller.getState().connect.outcome?.restartRequired === true })
  }
  return (
    <form data-connect-existing onSubmit={(event) => { event.preventDefault(); void submit() }}>
      <Field label={t("onboarding.server.connectAddress")} error={hostError}>
        <TextInput autoFocus value={state.form.sshHost} placeholder={t("onboarding.server.connectAddressPlaceholder", { host: SAMPLE_HOST })} autoComplete="off" spellCheck={false} aria-invalid={Boolean(hostError)} disabled={pending || connected} onChange={(event) => controller.setField("sshHost", event.target.value)} />
      </Field>
      <Field label={t("onboarding.server.connectCode")} hint={t("onboarding.server.connectCodeHint")} error={codeError}>
        <TextInput value={state.form.bootstrapCode} placeholder={t("onboarding.server.connectCodePlaceholder")} autoComplete="off" spellCheck={false} aria-invalid={Boolean(codeError)} disabled={pending || connected} onChange={(event) => controller.setField("bootstrapCode", event.target.value)} />
      </Field>
      <Primary type="submit" data-connect busy={pending || connected} disabled={pending || connected}>
        {connected ? t("onboarding.server.connectRestarting") : pending ? t("onboarding.server.connectBusy") : t("onboarding.server.connectButton")}
      </Primary>
    </form>
  )
}
