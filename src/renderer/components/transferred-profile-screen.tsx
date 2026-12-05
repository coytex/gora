"use client"

import { useMemo, useSyncExternalStore } from "react"
import { Button } from "./ui/button"
import { Input } from "./ui/input"
import { trpcClient } from "../lib/trpc"
import { applyRuntimeTargetStatus, type RuntimeTargetStatus } from "../lib/runtime-target"
import { Bilingual, bothLangs, type Line } from "./server-offline-screen"
import { currentIntlLocale, currentLocale, useLocale } from "../lib/i18n"
import {
  BOOTSTRAP_CODE_PATH,
  DEFAULT_IDENTITY_FILE,
  DEFAULT_TUNNEL_USER,
  createRuntimeTabController,
  type ConnectError,
  type RuntimeTabApi,
  type RuntimeTabController,
  type RuntimeTabState,
} from "./dialogs/settings-tabs/server-runtime-controller"

/**
 * Shown when the desktop starts on a LOCAL target whose profile is fenced by a
 * verified transfer (`data/transfer-fence.json`, server-runtime 5.2): the data
 * now lives on the owner's server, the local database is not opened, no agent
 * runs on this Mac, and the only way forward is to register this Mac with the
 * server (the device token can only be issued from here, through safeStorage).
 *
 * The connect form is the Settings → Server form (S17 controller): SSH host,
 * tunnel user (default gora-tunnel), identity file (default
 * ~/.ssh/gora_server_tunnel_ed25519), one-time bootstrap code. This screen
 * never removes the fence itself.
 *
 * Wording: in the Russian interface Russian first with English beneath, in the
 * English interface just English (both halves come from the language packs).
 */

type Fence = NonNullable<RuntimeTargetStatus["fence"]>

const L = (key: string, params?: Record<string, string>): Line => bothLangs(`core.transferred.${key}`, params)
const slash = (line: Line) => (currentLocale() === "en" ? line.en : `${line.ru} / ${line.en}`)

const VALIDATION: Record<string, string> = {
  "host-required": "validation.hostRequired",
  "code-required": "validation.codeRequired",
  "port-invalid": "validation.portInvalid",
  "identity-tilde": "validation.identityTilde",
}

function connectErrorText(error: ConnectError): string {
  return error.kind === "validation" ? slash(L(VALIDATION[error.code])) : error.message
}

export function formatFenceDate(fencedAt: number): string {
  if (!fencedAt) return "—"
  try {
    return new Intl.DateTimeFormat(currentIntlLocale(), { dateStyle: "medium", timeStyle: "short" }).format(fencedAt)
  } catch {
    return new Date(fencedAt).toISOString()
  }
}

function Field({ id, label, help, children }: { id: string; label: Line; help?: Line; children: React.ReactNode }) {
  return (
    <div className="space-y-2">
      <label className="text-meta font-medium text-foreground" htmlFor={id}>
        {slash(label)}
      </label>
      {children}
      {help ? <Bilingual line={help} className="text-meta text-muted-foreground [&>div:last-child]:opacity-80" /> : null}
    </div>
  )
}

export interface TransferredProfileScreenViewProps {
  target: RuntimeTargetStatus
  fence: Fence
  state: RuntimeTabState
  actions: Pick<RuntimeTabController, "setField" | "submitConnect" | "restart">
}

/** Pure view: rendered from the controller's snapshots (also by the contract test). */
export function TransferredProfileScreenView(props: TransferredProfileScreenViewProps) {
  const { target, fence, state, actions } = props
  useLocale() // re-render on a language change (the helpers read the current language)
  const outcome = state.connect.outcome
  // Connected in this session, or a server saved by an earlier connect: only the relaunch is left.
  const pendingServer = target.restartRequired && target.configured.kind === "server"
  const restartRequired = outcome?.restartRequired === true || pendingServer
  const pending = state.connect.status === "pending"
  const restarting = state.action.running === "restart"
  const savedServer =
    outcome?.serverId ?? (target.configured.kind === "server" ? target.configured.serverId : null)
  const savedHost =
    outcome?.sshHost ?? (target.configured.kind === "server" ? target.configured.sshHost ?? null : null)
  const carriedOver =
    outcome?.transferredFrom ??
    (target.configured.kind === "server" ? target.configured.transferredFrom?.transferId ?? null : null)

  return (
    <div
      aria-live="polite"
      data-transferred-profile-screen
      data-transfer-id={fence.transferId}
      className="h-screen w-screen overflow-y-auto bg-background select-none"
    >
      <div className="fixed top-0 left-0 right-0 h-10 z-10" style={{ WebkitAppRegion: "drag" } as React.CSSProperties} />
      <div className="mx-auto flex min-h-full w-full max-w-[600px] flex-col justify-center gap-5 px-6 pb-10 pt-16">
        <div className="space-y-2 text-center">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-muted text-title" aria-hidden>
            ⇪
          </div>
          <Bilingual
            line={L("title")}
            className="text-lead font-medium [&>div:last-child]:text-body [&>div:last-child]:font-normal"
          />
        </div>

        <Bilingual
          className="text-body text-center [&>div:last-child]:text-meta"
          line={L("intro")}
        />

        <dl
          className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-lg border border-hairline bg-muted/40 px-3 py-2 text-meta font-mono break-all text-muted-foreground"
          data-testid="fence-facts"
        >
          <dt>transfer</dt>
          <dd className="text-foreground">{fence.transferId}</dd>
          <dt>{slash(L("factFenced"))}</dt>
          <dd>{formatFenceDate(fence.fencedAt)}</dd>
          <dt>{slash(L("factState"))}</dt>
          <dd>
            {fence.activatedAt
              ? `${slash(L("activated"))} · ${formatFenceDate(fence.activatedAt)}`
              : slash(L("notActivated"))}
          </dd>
          {fence.serverBaseUrl ? (
            <>
              <dt>server</dt>
              <dd>{fence.serverBaseUrl}</dd>
            </>
          ) : null}
        </dl>

        {restartRequired ? (
          <div className="space-y-3 rounded-lg border border-hairline p-4" data-testid="restart-required">
            <Bilingual
              className="text-body [&>div:last-child]:text-meta"
              line={L("serverSaved", { details: `${savedServer ? `: ${savedServer}` : ""}${savedHost ? ` (${savedHost})` : ""}` })}
            />
            <Bilingual
              className="text-meta text-muted-foreground"
              line={
                carriedOver
                  ? L("transferConfirmed", { id: carriedOver })
                  : L("transferNotConfirmed")
              }
            />
            {state.action.error ? (
              <div role="alert" className="text-meta text-negative break-all">
                {state.action.error}
              </div>
            ) : null}
            <Button className="h-9 w-full" disabled={restarting} onClick={() => void actions.restart()}>
              {slash(L(restarting ? "restarting" : "restartNow"))}
            </Button>
          </div>
        ) : (
          <form
            className="space-y-4 rounded-lg border border-hairline bg-background p-4"
            data-testid="connect-form"
            onSubmit={(event) => {
              event.preventDefault()
              void actions.submitConnect()
            }}
          >
            <div className="text-body font-medium text-foreground">
              {slash(L("connectTitle"))}
            </div>
            <Bilingual
              className="text-meta text-muted-foreground [&>div:last-child]:opacity-80"
              line={L("bootstrapHelp", { path: BOOTSTRAP_CODE_PATH })}
            />
            <div className="grid gap-3 sm:grid-cols-2">
              <Field id="fenced-ssh-host" label={L("sshHost")}>
                <Input
                  id="fenced-ssh-host"
                  placeholder="gora.example.com"
                  value={state.form.sshHost}
                  onChange={(event) => actions.setField("sshHost", event.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                />
              </Field>
              <Field id="fenced-ssh-user" label={L("tunnelUser")}>
                <Input
                  id="fenced-ssh-user"
                  placeholder={DEFAULT_TUNNEL_USER}
                  value={state.form.sshUser}
                  onChange={(event) => actions.setField("sshUser", event.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                />
              </Field>
              <Field id="fenced-ssh-port" label={L("sshPort")}>
                <Input
                  id="fenced-ssh-port"
                  inputMode="numeric"
                  placeholder="22"
                  value={state.form.sshPort}
                  onChange={(event) => actions.setField("sshPort", event.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                />
              </Field>
              <Field
                id="fenced-identity"
                label={L("identityFile")}
                help={L("identityHelp")}
              >
                <Input
                  id="fenced-identity"
                  placeholder={DEFAULT_IDENTITY_FILE}
                  value={state.form.identityFile}
                  onChange={(event) => actions.setField("identityFile", event.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                />
              </Field>
            </div>
            <Field id="fenced-bootstrap-code" label={L("bootstrapCode")}>
              <Input
                id="fenced-bootstrap-code"
                type="password"
                placeholder={BOOTSTRAP_CODE_PATH}
                value={state.form.bootstrapCode}
                onChange={(event) => actions.setField("bootstrapCode", event.target.value)}
                autoComplete="off"
                spellCheck={false}
              />
            </Field>
            <Field id="fenced-device-label" label={L("deviceLabel")}>
              <Input
                id="fenced-device-label"
                value={state.form.deviceLabel}
                onChange={(event) => actions.setField("deviceLabel", event.target.value)}
                autoComplete="off"
              />
            </Field>
            {state.connect.error ? (
              <p role="alert" className="break-all text-meta text-negative">
                {connectErrorText(state.connect.error)}
              </p>
            ) : null}
            <Button type="submit" className="h-9 w-full" disabled={pending}>
              {slash(L(pending ? "connecting" : "connect"))}
            </Button>
          </form>
        )}
      </div>
    </div>
  )
}

/** `runtimeTarget.*` through the vanilla tRPC client; statuses it returns are applied at once. */
export function createTransferredProfileApi(client: Pick<typeof trpcClient, "runtimeTarget">): RuntimeTabApi {
  const runtime = client.runtimeTarget
  const apply = async (status: Promise<RuntimeTargetStatus>) => {
    const next = await status
    applyRuntimeTargetStatus(next)
    return next
  }
  return {
    connect: (input) => runtime.connect.mutate(input),
    disconnect: () => apply(runtime.disconnect.mutate()),
    reconnect: () => apply(runtime.reconnect.mutate()),
    restart: () => runtime.restart.mutate(),
    listDevices: () => runtime.listDevices.query(),
    revokeDevice: (deviceId) => runtime.revokeDevice.mutate({ deviceId }),
  }
}

export function TransferredProfileScreen({ target }: { target: RuntimeTargetStatus }) {
  const controller = useMemo(() => createRuntimeTabController(createTransferredProfileApi(trpcClient)), [])
  const state = useSyncExternalStore(controller.subscribe, controller.getState, controller.getState)
  const fence = target.fence
  if (!fence) return null
  return (
    <TransferredProfileScreenView
      target={target}
      fence={fence}
      state={state}
      actions={controller}
    />
  )
}
