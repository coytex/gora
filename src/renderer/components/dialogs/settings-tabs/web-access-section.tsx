import { useState } from "react"
import { toast } from "sonner"
import { Check, Copy, Loader2, Trash2, X } from "../../../icons/gora"
import { useT } from "../../../lib/i18n"
import { trpc } from "../../../lib/trpc"
import { Button } from "../../ui/button"
import { IconAction } from "../../ui/icon-action"
import { Input } from "../../ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../ui/select"
import { Switch } from "../../ui/switch"

/**
 * Settings → Devices → «Браузеры»: the owner's side of browser access (server `runtime.webAccess.*`).
 * Requests waiting for approval (the browser shows the same short code), one-time codes, web invitations, and the
 * browser devices with their terminal switch. Revocation reuses `runtimeTarget.access.revokeDevice`.
 */
const K = "settingsSystem.webAccess"
type Role = "projects" | "viewer" | "owner"

interface WebStatus { enabled: boolean }
interface WebRequest { id: string; code: string; label: string; ip: string; invite: { memberName: string; role: string } | null }
interface WebDevice { deviceId: string; label: string; lastSeenAt: number; idleExpiresAt: number; terminalEnabled: boolean; memberName: string | null; memberRole?: string | null; role?: { preset: string }; revokedAt: number | null }
interface WebCode { code: string; link: string }
interface WebInvite { memberName: string; link: string }

const when = (value: number) => new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(value)

export function WebAccessSection() {
  const t = useT()
  const utils = trpc.useUtils()
  const status = trpc.runtimeTarget.webAccess.status.useQuery(undefined, { retry: false })
  const enabled = (status.data as WebStatus | undefined)?.enabled === true
  const requests = trpc.runtimeTarget.webAccess.requests.useQuery(undefined, { enabled, refetchInterval: 3_000 })
  const devices = trpc.runtimeTarget.webAccess.devices.useQuery(undefined, { enabled, refetchInterval: 10_000 })
  const refresh = () => {
    void utils.runtimeTarget.webAccess.requests.invalidate()
    void utils.runtimeTarget.webAccess.devices.invalidate()
  }
  const fail = (error: unknown) => toast.error(error instanceof Error ? error.message : t(`${K}.failed`))
  const approve = trpc.runtimeTarget.webAccess.approve.useMutation({ onSuccess: refresh, onError: fail })
  const deny = trpc.runtimeTarget.webAccess.deny.useMutation({ onSuccess: refresh, onError: fail })
  const setTerminal = trpc.runtimeTarget.webAccess.setTerminal.useMutation({ onSuccess: refresh, onError: fail })
  const setRole = trpc.runtimeTarget.access.setRole.useMutation({ onSuccess: refresh, onError: fail })
  const revoke = trpc.runtimeTarget.access.revokeDevice.useMutation({ onSuccess: refresh, onError: fail })
  const createCode = trpc.runtimeTarget.webAccess.createCode.useMutation({ onError: fail })
  const createInvite = trpc.runtimeTarget.webAccess.createInvite.useMutation({ onError: fail })
  const [choice, setChoice] = useState<Record<string, { role: Role; terminal: boolean }>>({})
  // «Для себя» = owner; «Для команды» = this role (the browser then sees only shared projects).
  const [teamRole, setTeamRole] = useState<"projects" | "viewer">("projects")
  const [inviting, setInviting] = useState(false)
  const [inviteName, setInviteName] = useState("")
  const [inviteRole, setInviteRole] = useState<"member" | "observer">("member")

  if (status.isLoading || !status.data) return null
  const copy = async (text: string) => {
    await navigator.clipboard.writeText(text)
    toast.success(t(`${K}.copied`))
  }
  const origin = typeof window !== "undefined" ? window.location.origin : ""
  const absolute = (link: string) => (link.startsWith("/") && origin.startsWith("http") ? `${origin}${link}` : link)
  const roleName: Record<Role, string> = { projects: t(`${K}.roleProjects`), viewer: t(`${K}.roleViewer`), owner: t(`${K}.roleOwner`) }
  const requestList = (requests.data as WebRequest[] | undefined) ?? []
  const codeResult = createCode.data as WebCode | undefined
  const inviteResult = createInvite.data as WebInvite | undefined
  const live = ((devices.data as WebDevice[] | undefined) ?? []).filter((device) => device.revokedAt === null)

  return (
    <section className="space-y-3" data-section="web-access" data-settings-section="web-access">
      <h4 className="text-caption font-semibold text-foreground">{t(`${K}.title`)}</h4>
      <div className="settings-card space-y-3">
        <p className="text-meta text-muted-foreground">{enabled ? t(`${K}.description`) : t(`${K}.off`)}</p>
        {enabled ? (
          <>
            <div className="space-y-2" data-testid="web-requests">
              <h5 className="text-caption font-semibold text-foreground">{t(`${K}.requestsTitle`)}</h5>
              {requestList.length === 0 ? <p className="text-meta text-muted-foreground">{t(`${K}.requestsEmpty`)}</p> : null}
              {requestList.map((request) => {
                const pick = choice[request.id] ?? { role: "projects" as Role, terminal: false }
                return (
                  <div key={request.id} className="gora-req-row flex flex-wrap items-center gap-2" data-request-id={request.id}>
                    {/* Code and device on top; on a phone the controls below stay on one line (mobile.css) */}
                    <div className="gora-req-info contents">
                      <span className="font-mono text-caption font-semibold tracking-wider text-foreground" data-testid="web-request-code">{request.code}</span>
                      <span className="min-w-0 truncate text-meta text-muted-foreground">
                        {request.label} · {request.ip}
                        {request.invite ? ` · ${t(`${K}.invitedAs`, { name: request.invite.memberName })}` : ""}
                      </span>
                    </div>
                    <div className="gora-req-controls contents">
                      {request.invite ? null : (
                        <Select value={pick.role} onValueChange={(value) => setChoice({ ...choice, [request.id]: { ...pick, role: value as Role } })}>
                          <SelectTrigger className="h-7 w-auto px-2 text-meta" aria-label={t(`${K}.role`)}><SelectValue /></SelectTrigger>
                          <SelectContent>
                            {(["owner", "projects", "viewer"] as Role[]).map((role) => <SelectItem key={role} value={role}>{roleName[role]}</SelectItem>)}
                          </SelectContent>
                        </Select>
                      )}
                      <label className="flex items-center gap-1 text-meta text-muted-foreground">
                        <Switch checked={pick.terminal} onCheckedChange={(value) => setChoice({ ...choice, [request.id]: { ...pick, terminal: value } })} />
                        {t(`${K}.terminal`)}
                      </label>
                      <IconAction label={t(`${K}.approve`)} disabled={approve.isPending} onClick={() => approve.mutate({ requestId: request.id, role: pick.role, terminalEnabled: pick.terminal })}>
                        <Check />
                      </IconAction>
                      <IconAction label={t(`${K}.deny`)} disabled={deny.isPending} onClick={() => deny.mutate({ requestId: request.id })}>
                        <X />
                      </IconAction>
                    </div>
                  </div>
                )
              })}
            </div>

            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" disabled={createCode.isPending} title={t(`${K}.codeForSelfHint`)} data-testid="web-code-self" onClick={() => createCode.mutate({ role: "owner" })}>
                {createCode.isPending ? <Loader2 className="mr-2 size-4 animate-spin" /> : null}
                {t(`${K}.codeButton`)}: {t(`${K}.codeForSelf`)}
              </Button>
              <div className="flex items-center gap-1">
                <Button size="sm" variant="outline" disabled={createCode.isPending} title={t(`${K}.codeForTeamHint`)} data-testid="web-code-team" onClick={() => createCode.mutate({ role: teamRole })}>
                  {t(`${K}.codeButton`)}: {t(`${K}.codeForTeam`)}
                </Button>
                <Select value={teamRole} onValueChange={(value) => setTeamRole(value as "projects" | "viewer")}>
                  <SelectTrigger className="h-7 w-auto px-2 text-meta" aria-label={t(`${K}.role`)} data-testid="web-code-team-role"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {(["projects", "viewer"] as const).map((role) => <SelectItem key={role} value={role}>{roleName[role]}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <Button size="sm" variant="outline" onClick={() => setInviting(!inviting)}>{t(`${K}.inviteButton`)}</Button>
            </div>
            {codeResult ? (
              <div className="flex flex-wrap items-center gap-2" data-testid="web-code">
                <span className="font-mono text-caption font-semibold tracking-wider text-foreground">{codeResult.code}</span>
                <span className="text-meta text-muted-foreground" data-testid="web-code-role">{t(`${K}.codeRoleIs`, { role: roleName[(createCode.variables?.role ?? "projects") as Role] })}</span>
                <span className="text-meta text-muted-foreground">{t(`${K}.codeHint`, { minutes: 10 })}</span>
                <IconAction label={t(`${K}.copyLink`)} onClick={() => void copy(absolute(codeResult.link))}><Copy /></IconAction>
              </div>
            ) : null}
            {inviting ? (
              <form
                className="flex flex-wrap items-center gap-2"
                onSubmit={(event) => {
                  event.preventDefault()
                  if (inviteName.trim()) createInvite.mutate({ name: inviteName.trim(), role: inviteRole })
                }}
              >
                <Input className="h-7 w-40" placeholder={t(`${K}.inviteName`)} value={inviteName} maxLength={60} onChange={(event) => setInviteName(event.target.value)} />
                <Select value={inviteRole} onValueChange={(value) => setInviteRole(value as "member" | "observer")}>
                  <SelectTrigger className="h-7 w-auto px-2 text-meta"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="member">{t(`${K}.inviteMember`)}</SelectItem>
                    <SelectItem value="observer">{t(`${K}.inviteObserver`)}</SelectItem>
                  </SelectContent>
                </Select>
                <Button size="sm" type="submit" disabled={createInvite.isPending || !inviteName.trim()}>{t(`${K}.inviteCreate`)}</Button>
                <p className="w-full text-meta text-muted-foreground">{t(`${K}.inviteHint`)}</p>
              </form>
            ) : null}
            {inviteResult ? (
              <div className="flex items-center gap-2" data-testid="web-invite">
                <span className="min-w-0 truncate text-meta text-muted-foreground">{inviteResult.memberName}</span>
                <IconAction label={t(`${K}.copyLink`)} onClick={() => void copy(absolute(inviteResult.link))}><Copy /></IconAction>
              </div>
            ) : null}

            <div className="space-y-1" data-testid="web-devices">
              <h5 className="text-caption font-semibold text-foreground">{t(`${K}.devicesTitle`)}</h5>
              {live.length === 0 ? <p className="text-meta text-muted-foreground">{t(`${K}.devicesEmpty`)}</p> : null}
              {live.map((device) => (
                <div key={device.deviceId} className="flex flex-wrap items-center gap-2 text-meta" data-device-id={device.deviceId}>
                  <span className="text-caption font-medium text-foreground">{device.memberName ? `${device.memberName} · ` : ""}{device.label}</span>
                  <span className="text-muted-foreground">{t(`${K}.seen`, { when: when(device.lastSeenAt) })} · {t(`${K}.until`, { when: when(device.idleExpiresAt) })}</span>
                  {/* A non-owner member's browser takes the member's role; only the owner's own browsers have one to switch. */}
                  {!device.memberRole || device.memberRole === "owner" ? (
                    <Select
                      value={device.role?.preset ?? "owner"}
                      disabled={setRole.isPending}
                      onValueChange={(value) => setRole.mutate({ deviceId: device.deviceId, role: { preset: value as "owner" | "projects" | "viewer" } })}
                    >
                      <SelectTrigger className="h-7 w-auto px-2 text-meta" aria-label={t(`${K}.deviceRole`)} data-testid="web-device-role"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {(["owner", "projects", "viewer"] as Role[]).map((role) => <SelectItem key={role} value={role}>{roleName[role]}</SelectItem>)}
                        {device.role?.preset === "custom" ? <SelectItem value="custom" disabled>{t("settingsSystem.access.roles.custom")}</SelectItem> : null}
                      </SelectContent>
                    </Select>
                  ) : null}
                  <label className="ml-auto flex items-center gap-1 text-muted-foreground">
                    <Switch checked={device.terminalEnabled} aria-label={device.terminalEnabled ? t(`${K}.terminalOn`) : t(`${K}.terminalOff`)} onCheckedChange={(value) => setTerminal.mutate({ deviceId: device.deviceId, enabled: value })} />
                    {t(`${K}.terminal`)}
                  </label>
                  <IconAction label={t(`${K}.revoke`)} danger disabled={revoke.isPending} onClick={() => revoke.mutate({ deviceId: device.deviceId })}><Trash2 /></IconAction>
                </div>
              ))}
            </div>
          </>
        ) : null}
      </div>
    </section>
  )
}
