/**
 * State and actions of Settings → Server (server-runtime slice S17, task 3.5).
 *
 * A small framework-free store so the connect / disconnect / revoke flows are
 * exercised without a DOM: the tab subscribes with `useSyncExternalStore`, the
 * contract test drives it with a fake `RuntimeTabApi` and renders the view from
 * its snapshots.
 *
 * The device token never reaches the renderer (`runtimeTarget.*` neither takes
 * nor returns it); the only secret this module touches is the one-time
 * bootstrap code, which is dropped from the form as soon as it was submitted.
 */

export const DEFAULT_TUNNEL_USER = "gora-tunnel"
export const DEFAULT_IDENTITY_FILE = "~/.ssh/gora_server_tunnel_ed25519"
/** Where the server writes the one-time code (see deploy/server). */
export const BOOTSTRAP_CODE_PATH = "/srv/gora/profile/bootstrap-code"

export interface ConnectForm {
  sshHost: string
  sshUser: string
  identityFile: string
  sshPort: string
  bootstrapCode: string
  deviceLabel: string
}

/** Exactly what `runtimeTarget.connect` is called with. */
export interface ConnectInput {
  sshHost: string
  sshUser?: string
  identityFile?: string
  sshPort?: number
  bootstrapCode: string
  deviceLabel?: string
}

export interface ConnectOutcome {
  restartRequired: boolean
  serverId: string | null
  profileId: string | null
  sshHost: string | null
  /**
   * The transfer id when the main process recorded `transferredFrom` on the
   * new target (fenced local profile + the server holds the same transfer):
   * the renderer carries drafts / tabs / selection over on the next launch.
   */
  transferredFrom: string | null
}

export interface DeviceRow {
  id: string
  label: string
  platform: string
  createdAt: number | null
  lastSeenAt: number | null
  revokedAt: number | null
  current: boolean
}

/** The slice of `runtimeTarget.*` this tab uses (wired to tRPC in the tab). */
export interface RuntimeTabApi {
  connect(input: ConnectInput): Promise<{ restartRequired: boolean; target?: unknown }>
  disconnect(): Promise<unknown>
  reconnect(): Promise<unknown>
  restart(): Promise<unknown>
  listDevices(): Promise<unknown>
  revokeDevice(deviceId: string): Promise<unknown>
}

export type ConnectValidationCode = "host-required" | "code-required" | "port-invalid" | "identity-tilde"

export type ConnectError =
  | { kind: "validation"; code: ConnectValidationCode }
  | { kind: "request"; message: string }

export type RuntimeTabAction = "disconnect" | "reconnect" | "restart"

export interface RuntimeTabState {
  form: ConnectForm
  connect: {
    status: "idle" | "pending" | "done" | "error"
    error: ConnectError | null
    outcome: ConnectOutcome | null
  }
  action: { running: RuntimeTabAction | null; error: string | null }
  confirmDisconnect: boolean
  devices: { status: "idle" | "loading" | "ready" | "error"; items: DeviceRow[]; error: string | null }
  revoke: { pendingId: string | null; busyId: string | null; error: string | null }
}

export const EMPTY_FORM: ConnectForm = {
  sshHost: "",
  sshUser: "",
  identityFile: "",
  sshPort: "",
  bootstrapCode: "",
  deviceLabel: "",
}

export function createInitialState(): RuntimeTabState {
  return {
    form: { ...EMPTY_FORM },
    connect: { status: "idle", error: null, outcome: null },
    action: { running: null, error: null },
    confirmDisconnect: false,
    devices: { status: "idle", items: [], error: null },
    revoke: { pendingId: null, busyId: null, error: null },
  }
}

/**
 * Form → `runtimeTarget.connect` input. Empty optional fields are omitted so
 * the main process applies its defaults (user `gora-tunnel`, identity
 * `~/.ssh/gora_server_tunnel_ed25519` resolved against the real home — the
 * renderer cannot expand `~`, and the main process does not either).
 */
export function buildConnectInput(
  form: ConnectForm,
): { ok: true; input: ConnectInput } | { ok: false; code: ConnectValidationCode } {
  const sshHost = form.sshHost.trim()
  if (!sshHost) return { ok: false, code: "host-required" }
  const bootstrapCode = form.bootstrapCode.trim()
  if (!bootstrapCode) return { ok: false, code: "code-required" }

  const input: ConnectInput = { sshHost, bootstrapCode }

  const sshUser = form.sshUser.trim()
  if (sshUser) input.sshUser = sshUser

  const identityFile = form.identityFile.trim()
  if (identityFile) {
    if (identityFile.startsWith("~")) return { ok: false, code: "identity-tilde" }
    input.identityFile = identityFile
  }

  const port = form.sshPort.trim()
  if (port) {
    const value = Number(port)
    if (!/^\d+$/.test(port) || !Number.isInteger(value) || value < 1 || value > 65_535) {
      return { ok: false, code: "port-invalid" }
    }
    input.sshPort = value
  }

  const deviceLabel = form.deviceLabel.trim()
  if (deviceLabel) input.deviceLabel = deviceLabel

  return { ok: true, input }
}

function optionalNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

/** Defensive parse of `runtime.listDevices` (a forwarded, untyped response). */
export function normalizeDevices(value: unknown): DeviceRow[] {
  if (!Array.isArray(value)) return []
  const rows: DeviceRow[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue
    const record = entry as Record<string, unknown>
    if (typeof record.id !== "string" || !record.id) continue
    rows.push({
      id: record.id,
      label: typeof record.label === "string" && record.label ? record.label : record.id,
      platform: typeof record.platform === "string" ? record.platform : "",
      createdAt: optionalNumber(record.createdAt),
      lastSeenAt: optionalNumber(record.lastSeenAt),
      revokedAt: optionalNumber(record.revokedAt),
      current: record.current === true,
    })
  }
  // Active devices first, newest activity first.
  return rows.sort((a, b) => {
    if ((a.revokedAt === null) !== (b.revokedAt === null)) return a.revokedAt === null ? -1 : 1
    return (b.lastSeenAt ?? b.createdAt ?? 0) - (a.lastSeenAt ?? a.createdAt ?? 0)
  })
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function pickString(record: Record<string, unknown> | null, key: string): string | null {
  const value = record?.[key]
  return typeof value === "string" && value ? value : null
}

export function createRuntimeTabController(api: RuntimeTabApi) {
  let state = createInitialState()
  const listeners = new Set<() => void>()
  let devicesRequest = 0

  const set = (next: RuntimeTabState) => {
    state = next
    for (const listener of [...listeners]) listener()
  }
  const patch = (partial: Partial<RuntimeTabState>) => set({ ...state, ...partial })

  const runAction = async (
    action: RuntimeTabAction,
    run: () => Promise<unknown>,
    extra: Partial<RuntimeTabState> = {},
  ): Promise<boolean> => {
    if (state.action.running) return false
    patch({ ...extra, action: { running: action, error: null } })
    try {
      await run()
      patch({ action: { running: null, error: null } })
      return true
    } catch (error) {
      patch({ action: { running: null, error: messageOf(error) } })
      return false
    }
  }

  /** Reload the device list (server mode, connected). Out-of-order responses are dropped. */
  const refreshDevices = async (): Promise<void> => {
    const request = ++devicesRequest
    patch({ devices: { ...state.devices, status: "loading", error: null } })
    try {
      const items = normalizeDevices(await api.listDevices())
      if (request !== devicesRequest) return
      patch({ devices: { status: "ready", items, error: null } })
    } catch (error) {
      if (request !== devicesRequest) return
      patch({ devices: { status: "error", items: state.devices.items, error: messageOf(error) } })
    }
  }

  /** Register this Mac with the server; the switch applies after a restart. */
  const submitConnect = async (): Promise<boolean> => {
    if (state.connect.status === "pending") return false
    const built = buildConnectInput(state.form)
    if (!built.ok) {
      patch({ connect: { status: "error", error: { kind: "validation", code: built.code }, outcome: null } })
      return false
    }
    patch({ connect: { status: "pending", error: null, outcome: null } })
    try {
      const result = await api.connect(built.input)
      const target =
        result.target && typeof result.target === "object" ? (result.target as Record<string, unknown>) : null
      const transferred =
        target?.transferredFrom && typeof target.transferredFrom === "object"
          ? (target.transferredFrom as Record<string, unknown>)
          : null
      set({
        ...state,
        // The code is single-use: it must not linger in the form.
        form: { ...state.form, bootstrapCode: "" },
        connect: {
          status: "done",
          error: null,
          outcome: {
            restartRequired: result.restartRequired === true,
            serverId: pickString(target, "serverId"),
            profileId: pickString(target, "profileId"),
            sshHost: built.input.sshHost,
            transferredFrom: pickString(transferred, "transferId"),
          },
        },
      })
      return true
    } catch (error) {
      patch({ connect: { status: "error", error: { kind: "request", message: messageOf(error) }, outcome: null } })
      return false
    }
  }

  /** Revoke the device the user confirmed; never revokes without `askRevoke`. */
  const confirmRevoke = async (): Promise<boolean> => {
    const deviceId = state.revoke.pendingId
    if (!deviceId || state.revoke.busyId) return false
    patch({ revoke: { pendingId: deviceId, busyId: deviceId, error: null } })
    try {
      const result = await api.revokeDevice(deviceId)
      const self = !!result && typeof result === "object" && (result as Record<string, unknown>).self === true
      patch({ revoke: { pendingId: null, busyId: null, error: null } })
      if (self) {
        // This Mac revoked itself: the server drops the connection now, so
        // reloading the list would only fail. Mark the row instead.
        patch({
          devices: {
            ...state.devices,
            items: state.devices.items.map((device) =>
              device.id === deviceId ? { ...device, revokedAt: Date.now() } : device,
            ),
          },
        })
      } else {
        await refreshDevices()
      }
      return true
    } catch (error) {
      patch({ revoke: { pendingId: deviceId, busyId: null, error: messageOf(error) } })
      return false
    }
  }

  return {
    getState: (): RuntimeTabState => state,

    subscribe(listener: () => void): () => void {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    setField(field: keyof ConnectForm, value: string): void {
      patch({
        form: { ...state.form, [field]: value },
        // A new edit clears the previous failure, not a success banner.
        connect: state.connect.status === "error" ? { ...state.connect, status: "idle", error: null } : state.connect,
      })
    },

    submitConnect,

    askDisconnect(): void {
      patch({ confirmDisconnect: true, action: { ...state.action, error: null } })
    },

    cancelDisconnect(): void {
      patch({ confirmDisconnect: false })
    },

    disconnect: () => runAction("disconnect", () => api.disconnect(), { confirmDisconnect: false }),
    reconnect: () => runAction("reconnect", () => api.reconnect()),
    restart: () => runAction("restart", () => api.restart()),

    refreshDevices,

    askRevoke(deviceId: string): void {
      patch({ revoke: { pendingId: deviceId, busyId: null, error: null } })
    },

    cancelRevoke(): void {
      patch({ revoke: { pendingId: null, busyId: null, error: null } })
    },

    confirmRevoke,
  }
}

export type RuntimeTabController = ReturnType<typeof createRuntimeTabController>
