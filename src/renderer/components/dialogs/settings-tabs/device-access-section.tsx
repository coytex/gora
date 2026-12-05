import { Check, Loader2, Pencil, Settings2, Trash2, Unplug, X } from "../../../icons/gora"
import type { trpcClient } from "../../../lib/trpc"
import { cn } from "../../../lib/utils"
import { currentIntlLocale, translate, useT } from "../../../lib/i18n"
import type { Translate } from "../../../../shared/i18n"
import type { AreaAccess, DeviceArea, DeviceFileScope, DevicePermissions, DeviceRolePreset } from "../../../../shared/device-roles"
import { Button } from "../../ui/button"
import { IconAction } from "../../ui/icon-action"
import { Input } from "../../ui/input"
import { SegmentedControl } from "../../ui/segmented-control"
import { confirmDialog } from "../../ui/confirm-dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../ui/select"
import {
  ACCESS_AREAS,
  ACCESS_FILE_SCOPES,
  ACCESS_PRESETS,
  auditRow,
  canManage,
  inactiveDevices,
  isLastOwner,
  levelsForArea,
  projectsNeedTerminal,
  shellLevelAreas,
  type AccessDevice,
  type AccessError,
  type AccessSession,
  type AccessToken,
  type AuditRow,
  type DeviceAccessApi,
  type DeviceAccessController,
  type DeviceAccessState,
} from "./device-access-controller"

/**
 * Settings → Devices & access: roles, live sessions, tokens and the audit
 * list of the server's paired devices. A pure view of `DeviceAccessState`;
 * wording comes from the settingsSystem language pack (`access.*`), server
 * refusals are shown as the server sent them (already localized).
 */

const K = "settingsSystem.access"

function formatTime(value: number | null): string {
  if (!value) return translate(`${K}.never`)
  return new Intl.DateTimeFormat(currentIntlLocale(), { dateStyle: "medium", timeStyle: "short" }).format(value)
}

/** «была сегодня», «была вчера», «была 3 ноября»: the exact time is not needed to tell a live device from a dead one. */
function seenText(t: Translate, value: number | null, now = Date.now()): string {
  if (!value) return t(`${K}.seenNever`)
  const day = (time: number) => new Date(time).setHours(0, 0, 0, 0)
  const days = Math.round((day(now) - day(value)) / 86_400_000)
  if (days <= 0) return t(`${K}.seenToday`)
  if (days === 1) return t(`${K}.seenYesterday`)
  return t(`${K}.seenOn`, { date: new Intl.DateTimeFormat(currentIntlLocale(), { day: "numeric", month: "long" }).format(value) })
}

const roleName = (t: Translate, preset: DeviceRolePreset) => t(`${K}.roles.${preset}`)

/** The server's message, or the localized last-owner hint for `LAST_OWNER`. */
function errorText(t: Translate, error: AccessError): string {
  return error.cause === "LAST_OWNER" ? t(`${K}.lastOwnerHint`) : error.message
}

function Chip({ children, tone = "muted" }: { children: string; tone?: "muted" | "primary" }) {
  return (
    <span
      className={cn(
        "inline-flex h-5 items-center rounded-full px-2 text-meta font-normal",
        tone === "primary" ? "bg-foreground/[0.09] text-foreground" : "bg-foreground/[0.05] text-muted-foreground",
      )}
    >
      {children}
    </span>
  )
}

function SubTitle({ text }: { text: string }) {
  return <h5 className="text-caption font-semibold text-foreground">{text}</h5>
}

export type DeviceAccessActions = Pick<
  DeviceAccessController,
  | "refresh"
  | "pickRole"
  | "editCustom"
  | "setCustomArea"
  | "setCustomScope"
  | "cancelCustom"
  | "saveCustom"
  | "startRename"
  | "setRenameDraft"
  | "cancelRename"
  | "commitRename"
  | "disconnect"
  | "revokeInactive"
  | "askConfirm"
  | "cancelConfirm"
  | "confirm"
>

export function DeviceAccessView({ state, actions }: { state: DeviceAccessState; actions: DeviceAccessActions }) {
  const t = useT()
  if (state.status === "idle" || (state.status === "loading" && !state.overview)) {
    return (
      <div className="flex items-center gap-2 text-meta text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        {t(`${K}.loading`)}
      </div>
    )
  }
  const owner = canManage(state)
  const overview = state.overview
  return (
    <div className="space-y-6" data-testid="device-access">
      {state.me?.role && !owner ? <MyRole preset={state.me.role.preset} permissions={state.me.permissions} /> : null}

      {state.error ? (
        <div className="flex items-center justify-between gap-3 text-meta" role="alert">
          <span className={cn("break-all", state.me ? "text-muted-foreground" : "text-negative")}>{errorText(t, state.error)}</span>
          <Button size="sm" variant="ghost" onClick={() => void actions.refresh()}>
            {t("settingsSystem.server.retryLabel")}
          </Button>
        </div>
      ) : null}

      {overview ? (
        <>
          <div className="space-y-2">
            {overview.devices.length === 0 ? <p className="text-meta text-muted-foreground">{t("settingsSystem.server.devicesEmpty")}</p> : null}
            <ul className="settings-group" data-testid="access-devices">
              {overview.devices.map((device) => (
                <AccessDeviceItem key={device.id} device={device} state={state} actions={actions} />
              ))}
            </ul>
            {owner && inactiveDevices(overview).length > 0 ? (
              <Button size="sm" variant="outline" disabled={state.busy !== null} onClick={() => void confirmDialog({ title: t(`${K}.inactiveTitle`, { count: inactiveDevices(overview).length }), description: t(`${K}.inactiveText`), confirmText: t(`${K}.inactiveConfirm`), destructive: true }).then((ok) => { if (ok) void actions.revokeInactive() })}>
                {state.busy === "revoke-inactive" ? <Loader2 className="mr-2 size-4 animate-spin" /> : null}
                {t(`${K}.inactiveButton`, { count: inactiveDevices(overview).length })}
              </Button>
            ) : null}
          </div>
          <details className="settings-more" data-testid="access-more">
            <summary>{t(`${K}.more`)}</summary>
            <div className="space-y-6 pt-3">
              <TokenList state={state} actions={actions} />
              <AuditList state={state} />
            </div>
          </details>
        </>
      ) : null}
    </div>
  )
}

/** A device without the right to manage devices sees its own role, read-only. */
function MyRole({ preset, permissions }: { preset: DeviceRolePreset; permissions: DevicePermissions | null }) {
  const t = useT()
  return (
    <div className="settings-card" data-testid="access-my-role">
      <div className="text-caption font-medium text-foreground">{t(`${K}.myRole`, { role: roleName(t, preset) })}</div>
      {permissions ? (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-meta">
          {ACCESS_AREAS.map((area) => (
            <div key={area} className="contents">
              <dt className="text-muted-foreground">{t(`${K}.areas.${area}`)}</dt>
              <dd className="text-foreground">
                {t(`${K}.levels.${permissions.areas[area]}`)}
                {area === "files" && permissions.areas.files !== "none" ? ` · ${t(`${K}.scopes.${permissions.fileScope}`)}` : ""}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      <p className="settings-caption">{t(`${K}.ownerOnly`)}</p>
    </div>
  )
}

function AccessDeviceItem({ device, state, actions }: { device: AccessDevice; state: DeviceAccessState; actions: DeviceAccessActions }) {
  const t = useT()
  const owner = canManage(state)
  const revoked = device.revokedAt !== null
  const lastOwner = isLastOwner(device, state.overview)
  const renaming = state.rename?.deviceId === device.id
  const editing = state.custom?.deviceId === device.id
  const confirming = state.confirm?.kind === "device" && state.confirm.id === device.id
  const busy = state.busy !== null
  const error = state.actionError?.targetId === device.id ? state.actionError : null
  const sessionsAvailable = state.overview?.sessionsAvailable === true

  return (
    <li className={cn("settings-list-item", revoked && "opacity-70")} data-device-id={device.id} data-role={device.role.preset}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          {renaming && state.rename ? (
            <form
              className="flex items-center gap-1"
              onSubmit={(event) => {
                event.preventDefault()
                void actions.commitRename()
              }}
            >
              <Input
                autoFocus
                aria-label={t(`${K}.renameField`)}
                value={state.rename.draft}
                maxLength={120}
                className="h-7 max-w-xs"
                onChange={(event) => actions.setRenameDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.preventDefault()
                    actions.cancelRename()
                  }
                }}
              />
              <IconAction type="submit" label={t(`${K}.renameSave`)} disabled={busy || !state.rename.draft.trim()}>
                <Check />
              </IconAction>
              <IconAction label={t(`${K}.cancel`)} onClick={actions.cancelRename} disabled={busy}>
                <X />
              </IconAction>
            </form>
          ) : (
            <div className="flex flex-wrap items-center gap-2 text-caption font-medium text-foreground">
              <span className="truncate">{device.label}</span>
              {device.current ? <Chip tone="primary">{t(`${K}.thisDevice`)}</Chip> : null}
              {revoked ? <Chip>{t(`${K}.revoked`)}</Chip> : null}
            </div>
          )}
          <div className="text-meta text-muted-foreground">
            {[device.platform, seenText(t, device.lastSeenAt)]
              .filter(Boolean)
              .join(" · ")}
          </div>
        </div>
        {owner && !revoked && !renaming ? (
          <div className="settings-hover-actions flex shrink-0 items-center gap-1">
            <IconAction label={t(`${K}.rename`)} onClick={() => actions.startRename(device.id)} disabled={busy}>
              <Pencil />
            </IconAction>
            {sessionsAvailable ? (
              <IconAction label={t(`${K}.disconnectNow`)} onClick={() => void actions.disconnect(device.id)} disabled={busy || device.sessions.length === 0}>
                {state.busy === `disconnect:${device.id}` ? <Loader2 className="animate-spin" /> : <Unplug />}
              </IconAction>
            ) : null}
            <IconAction
              label={lastOwner ? t(`${K}.revokeLastOwner`) : t(`${K}.revoke`)}
              danger
              onClick={() => actions.askConfirm({ kind: "device", id: device.id })}
              disabled={busy || lastOwner || confirming}
            >
              <Trash2 />
            </IconAction>
          </div>
        ) : null}
      </div>

      {!revoked ? (
        <div className="flex flex-wrap items-center gap-2 text-meta">
          <span className="text-muted-foreground">{t(`${K}.roleLabel`)}</span>
          {owner ? (
            <Select
              value={editing ? "custom" : device.role.preset}
              onValueChange={(value) => void actions.pickRole(device.id, value as DeviceRolePreset)}
              disabled={busy}
            >
              <SelectTrigger className="h-7 w-auto px-2" aria-label={t(`${K}.roleFor`, { label: device.label })} title={t(`${K}.roleHints.${device.role.preset}`)}>
                <SelectValue>{roleName(t, editing ? "custom" : device.role.preset)}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {ACCESS_PRESETS.map((preset) => (
                  <SelectItem key={preset} value={preset} disabled={lastOwner && preset !== "owner"}>
                    {roleName(t, preset)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <span className="text-foreground" data-testid="role-readonly" title={t(`${K}.roleHints.${device.role.preset}`)}>{roleName(t, device.role.preset)}</span>
          )}
          {state.busy === `role:${device.id}` ? <Loader2 className="size-4 animate-spin text-muted-foreground" /> : null}
          {owner && device.role.preset === "custom" && !editing && !lastOwner ? (
            <IconAction label={t(`${K}.customEdit`)} size="sm" onClick={() => actions.editCustom(device.id)} disabled={busy}>
              <Settings2 />
            </IconAction>
          ) : null}
        </div>
      ) : null}

      {owner && lastOwner ? <p className="settings-caption" data-testid="last-owner-hint">{t(`${K}.lastOwnerHint`)}</p> : null}

      {editing && state.custom ? (
        <CustomEditor label={device.label} permissions={state.custom.permissions} busy={state.busy === `role:${device.id}`} actions={actions} />
      ) : null}

      {!revoked ? <DeviceDetails device={device} sessions={sessionsAvailable ? device.sessions : null} /> : null}

      {confirming ? (
        <ConfirmBox
          text={t(`${K}.revokeText`, { label: device.label })}
          warning={device.current ? t(`${K}.revokeSelfWarning`) : null}
          busy={state.busy === `revoke:${device.id}`}
          error={error}
          actions={actions}
        />
      ) : error ? (
        <p role="alert" className="break-all text-meta text-negative">
          {errorText(t, error)}
        </p>
      ) : null}
    </li>
  )
}

/** Added date and live sessions of a device, one click away. */
function DeviceDetails({ device, sessions }: { device: AccessDevice; sessions: AccessSession[] | null }) {
  const t = useT()
  return (
    <details className="settings-more text-meta" data-testid="device-sessions">
      <summary>{t(`${K}.more`)}</summary>
      <div className="space-y-1 pt-2">
        <div className="text-muted-foreground">{t(`${K}.created`, { time: formatTime(device.createdAt) })}</div>
        {sessions === null ? null : sessions.length === 0 ? <div className="text-muted-foreground">{t(`${K}.noSessions`)}</div> : (
          <>
            <div className="text-muted-foreground">{t(`${K}.sessions`, { count: sessions.length })}</div>
            <ul className="space-y-1">
              {sessions.map((session) => (
                <li key={session.id} className="flex min-w-0 gap-2 text-foreground">
                  <span className="shrink-0">{t(`${K}.sessionSince`, { time: formatTime(session.connectedAt) })}</span>
                  {session.remoteAddress ? <span className="shrink-0 font-mono text-muted-foreground">{session.remoteAddress}</span> : null}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </details>
  )
}

function CustomEditor({
  label,
  permissions,
  busy,
  actions,
}: {
  label: string
  permissions: DevicePermissions
  busy: boolean
  actions: Pick<DeviceAccessActions, "setCustomArea" | "setCustomScope" | "cancelCustom" | "saveCustom">
}) {
  const t = useT()
  const shell = shellLevelAreas(permissions)
  return (
    <div className="space-y-3 rounded-lg border border-border p-3" data-testid="custom-editor">
      <div className="text-caption font-medium text-foreground">{t(`${K}.customTitle`, { label })}</div>
      <div className="divide-y divide-border">
        {ACCESS_AREAS.map((area) => (
          <AreaRow key={area} area={area} permissions={permissions} actions={actions} />
        ))}
      </div>
      {projectsNeedTerminal(permissions) ? (
        <p className="settings-caption text-warning" data-testid="projects-terminal-hint">
          {t(`${K}.projectsNeedTerminalHint`)}
        </p>
      ) : null}
      {shell.map((area) => (
        <p key={area} className="settings-caption text-warning" data-testid={`shell-hint-${area}`}>
          {t(`${K}.shellHints.${area}`)}
        </p>
      ))}
      <div className="flex gap-2">
        <Button size="sm" onClick={() => void actions.saveCustom()} disabled={busy}>
          {busy ? <Loader2 className="mr-2 size-4 animate-spin" /> : null}
          {t(`${K}.customSave`)}
        </Button>
        <Button size="sm" variant="ghost" onClick={actions.cancelCustom} disabled={busy}>
          {t(`${K}.cancel`)}
        </Button>
      </div>
    </div>
  )
}

function AreaRow({
  area,
  permissions,
  actions,
}: {
  area: DeviceArea
  permissions: DevicePermissions
  actions: Pick<DeviceAccessActions, "setCustomArea" | "setCustomScope">
}) {
  const t = useT()
  const level = permissions.areas[area]
  return (
    <div className="space-y-2 py-2" data-area={area}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-meta font-medium text-foreground">{t(`${K}.areas.${area}`)}</div>
          {area === "devices" ? <div className="text-meta text-muted-foreground">{t(`${K}.devicesAreaHint`)}</div> : null}
        </div>
        <SegmentedControl<AreaAccess>
          size="sm"
          aria-label={t(`${K}.areas.${area}`)}
          value={level}
          onChange={(value) => actions.setCustomArea(area, value)}
          options={levelsForArea(area).map((value) => ({ value, label: t(`${K}.levels.${value}`) }))}
        />
      </div>
      {area === "files" && level !== "none" ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-meta text-muted-foreground">{t(`${K}.fileScopeLabel`)}</div>
          <SegmentedControl<DeviceFileScope>
            size="sm"
            aria-label={t(`${K}.fileScopeLabel`)}
            value={permissions.fileScope}
            onChange={(value) => actions.setCustomScope(value)}
            options={ACCESS_FILE_SCOPES.map((value) => ({ value, label: t(`${K}.scopes.${value}`) }))}
          />
        </div>
      ) : null}
    </div>
  )
}

function ConfirmBox({
  text,
  warning,
  busy,
  error,
  actions,
}: {
  text: string
  warning: string | null
  busy: boolean
  error: AccessError | null
  actions: Pick<DeviceAccessActions, "confirm" | "cancelConfirm">
}) {
  const t = useT()
  return (
    <div className="space-y-2 rounded-lg border border-border p-3" data-testid="access-confirm">
      <p className="text-meta text-foreground">{text}</p>
      {warning ? <p className="text-meta text-negative">{warning}</p> : null}
      {error ? (
        <p role="alert" className="break-all text-meta text-negative">
          {errorText(t, error)}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button size="sm" variant="destructive" onClick={() => void actions.confirm()} disabled={busy}>
          {busy ? <Loader2 className="mr-2 size-4 animate-spin" /> : null}
          {busy ? t(`${K}.revoking`) : t(`${K}.revokeConfirm`)}
        </Button>
        <Button size="sm" variant="ghost" onClick={actions.cancelConfirm} disabled={busy}>
          {t(`${K}.cancel`)}
        </Button>
      </div>
    </div>
  )
}

function TokenList({ state, actions }: { state: DeviceAccessState; actions: DeviceAccessActions }) {
  const t = useT()
  const overview = state.overview!
  const deviceLabel = (id: string | null) => (id ? (overview.devices.find((device) => device.id === id)?.label ?? id) : "")
  if (overview.agentTokens.length === 0 && overview.lockedAssistant.length === 0) return null
  return (
    <div className="space-y-4" data-testid="access-tokens">
      {overview.agentTokens.length > 0 ? (
        <div className="space-y-2">
          <SubTitle text={t(`${K}.tokensTitle`)} />
          <ul className="settings-group">
            {overview.agentTokens.map((token) => (
              <TokenItem
                key={token.id}
                kind="agent-token"
                token={token}
                title={token.name}
                detail={token.scopes.length ? t(`${K}.tokenScopes`, { scopes: token.scopes.join(", ") }) : t(`${K}.tokenNoScopes`)}
                confirmText={t(`${K}.tokenRevokeText`, { name: token.name })}
                state={state}
                actions={actions}
              />
            ))}
          </ul>
        </div>
      ) : null}
      {overview.lockedAssistant.length > 0 ? (
        <div className="space-y-2">
          <SubTitle text={t(`${K}.lockedTitle`)} />
          <ul className="settings-group">
            {overview.lockedAssistant.map((token) => (
              <TokenItem
                key={token.id}
                kind="locked-assistant"
                token={token}
                title={t(`${K}.lockedFor`, { label: deviceLabel(token.deviceId) })}
                detail={null}
                confirmText={t(`${K}.lockedRevokeText`, { label: deviceLabel(token.deviceId) })}
                state={state}
                actions={actions}
              />
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  )
}

function TokenItem({
  kind,
  token,
  title,
  detail,
  confirmText,
  state,
  actions,
}: {
  kind: "agent-token" | "locked-assistant"
  token: AccessToken
  title: string
  detail: string | null
  confirmText: string
  state: DeviceAccessState
  actions: DeviceAccessActions
}) {
  const t = useT()
  // Lock-screen tokens are revoked per phone.
  const id = kind === "locked-assistant" ? (token.deviceId ?? token.id) : token.id
  const revoked = token.revokedAt !== null
  const expired = !revoked && token.expiresAt !== null && token.expiresAt <= Date.now()
  const confirming = state.confirm?.kind === kind && state.confirm.id === id
  const error = state.actionError?.targetId === id ? state.actionError : null
  return (
    <li className={cn("settings-list-item", (revoked || expired) && "opacity-70")} data-token-id={token.id}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-caption font-medium text-foreground">
            <span className="truncate">{title}</span>
            {revoked ? <Chip>{t(`${K}.revoked`)}</Chip> : null}
            {expired ? <Chip>{t(`${K}.expired`)}</Chip> : null}
            {token.sessions.length > 0 ? <Chip tone="primary">{t(`${K}.sessions`, { count: token.sessions.length })}</Chip> : null}
          </div>
          {detail ? <div className="break-all text-meta text-muted-foreground">{detail}</div> : null}
          <div className="text-meta text-muted-foreground">
            {t(`${K}.created`, { time: formatTime(token.createdAt) })} · {t(`${K}.lastSeen`, { time: formatTime(token.lastSeenAt) })}
          </div>
        </div>
        {canManage(state) && !revoked ? (
          <IconAction label={t(`${K}.revoke`)} danger onClick={() => actions.askConfirm({ kind, id })} disabled={state.busy !== null || confirming}>
            <Trash2 />
          </IconAction>
        ) : null}
      </div>
      {confirming ? (
        <ConfirmBox text={confirmText} warning={null} busy={state.busy === `revoke:${id}`} error={error} actions={actions} />
      ) : error ? (
        <p role="alert" className="break-all text-meta text-negative">
          {errorText(t, error)}
        </p>
      ) : null}
    </li>
  )
}

function auditSide(t: Translate, side: AuditRow["from"]): string {
  if (!side) return ""
  return "role" in side ? roleName(t, side.role) : side.text
}

function AuditList({ state }: { state: DeviceAccessState }) {
  const t = useT()
  const overview = state.overview!
  const rows = overview.audit.map((entry) => auditRow(entry, overview))
  return (
    <div className="space-y-2" data-testid="access-audit">
      <SubTitle text={t(`${K}.auditTitle`)} />
      {rows.length === 0 ? (
        <p className="text-meta text-muted-foreground">{t(`${K}.auditEmpty`)}</p>
      ) : (
        <ul className="settings-group">
          {rows.map((row) => {
            const target =
              row.targetKind === "agent-token"
                ? t(`${K}.auditTargets.agentToken`, { name: row.target })
                : row.targetKind === "locked-assistant-token"
                  ? t(`${K}.auditTargets.lockedAssistant`, { label: row.target })
                  : row.target
            const change = row.from && row.to ? `${auditSide(t, row.from)} → ${auditSide(t, row.to)}` : null
            return (
              <li key={row.id} className="settings-list-item gap-1 text-meta" data-audit-action={row.action}>
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-muted-foreground">{formatTime(row.at)}</span>
                  <span className="text-foreground">{row.actor ?? t(`${K}.auditServer`)}</span>
                  <span className="text-muted-foreground">{t(`${K}.auditActions.${row.action}`)}</span>
                  <span className="font-medium text-foreground">{target}</span>
                </div>
                {change ? <div className="text-muted-foreground">{change}</div> : null}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

// ── Wiring ───────────────────────────────────────────────────────────────────

/** Remote `runtimeTarget.access.*` / `runtimeTarget.agentTokens.*` calls (forwarded to the server). */
export function createDeviceAccessApi(client: Pick<typeof trpcClient, "runtimeTarget">): DeviceAccessApi {
  const runtime = client.runtimeTarget
  return {
    me: () => runtime.access.me.query(),
    overview: () => runtime.access.overview.query(),
    setRole: (input) => runtime.access.setRole.mutate(input),
    rename: (input) => runtime.access.rename.mutate(input),
    disconnect: (input) => runtime.access.disconnect.mutate(input),
    revokeDevice: (input) => runtime.access.revokeDevice.mutate(input),
    revokeLockedAssistant: (input) => runtime.access.revokeLockedAssistant.mutate(input),
    revokeAgentToken: (input) => runtime.agentTokens.revoke.mutate(input),
  }
}
