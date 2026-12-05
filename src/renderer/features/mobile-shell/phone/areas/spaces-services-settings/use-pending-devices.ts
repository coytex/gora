import { trpc } from "../../../../../lib/trpc"

interface WebStatus { enabled: boolean }

/**
 * Browsers and phones waiting for the owner to approve them («Устройства и доступ»): the same query Settings → Devices uses
 * (server `runtimeTarget.webAccess`), so the number on the Сервисы row matches the list behind it. 0 when web access is off or
 * the runtime has no such route.
 */
export function usePendingDevices(): { requests: number; devices: number } {
  const status = trpc.runtimeTarget.webAccess.status.useQuery(undefined, { retry: false, staleTime: 15_000 })
  const enabled = (status.data as WebStatus | undefined)?.enabled === true
  const requests = trpc.runtimeTarget.webAccess.requests.useQuery(undefined, { enabled, refetchInterval: 5_000, retry: false })
  const devices = trpc.runtimeTarget.webAccess.devices.useQuery(undefined, { enabled, refetchInterval: 30_000, retry: false })
  const live = ((devices.data as Array<{ revokedAt: number | null }> | undefined) ?? []).filter((d) => d.revokedAt === null).length
  return { requests: enabled ? ((requests.data as unknown[] | undefined) ?? []).length : 0, devices: live }
}
