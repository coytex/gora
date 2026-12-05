/**
 * The error a device sees when its role refuses a call
 * (src/shared/device-roles.ts): FORBIDDEN with a readable message in the
 * server's interface language and a stable `data.cause`
 * (`DEVICE_ROLE_FORBIDDEN`) plus `data.reason`, `data.area` and `data.role`,
 * so clients can react without parsing the text.
 */
import { TRPCError } from "@trpc/server"
import {
  DEVICE_ROLE_FORBIDDEN,
  type DeviceDenyReason,
  type DeviceFileScope,
  type DeviceRole,
  type ProcedureArea,
} from "../../../shared/device-roles"
import { tm } from "../i18n"

/** Carries the allow-listed error data (see `procedureErrorDataFromError` in ./index.ts). */
class DeviceRoleErrorData extends Error {
  readonly procedureErrorData: Readonly<Record<string, unknown>>
  constructor(data: Record<string, unknown>, message: string) {
    super(message)
    this.name = "DeviceRoleErrorData"
    this.procedureErrorData = data
  }
}

export const roleLabel = (role: DeviceRole): string => tm(`srvConnection.access.roles.${role.preset}`)
export const areaLabel = (area: ProcedureArea): string => tm(`srvConnection.access.areas.${area}`)
export const scopeLabel = (scope: DeviceFileScope): string => tm(`srvConnection.access.scopes.${scope}`)

export function deviceRoleForbidden(
  role: DeviceRole,
  reason: DeviceDenyReason,
  area: ProcedureArea | null,
  scope?: DeviceFileScope,
): TRPCError {
  const params = { role: roleLabel(role), area: area ? areaLabel(area) : "", scope: scope ? scopeLabel(scope) : "" }
  const message =
    reason === "area" && area
      ? tm("srvConnection.access.denied.area", params)
      : reason === "read-only" && area
        ? tm("srvConnection.access.denied.readOnly", params)
        : reason === "owner-only"
          ? tm("srvConnection.access.denied.ownerOnly", params)
          : reason === "path"
            ? tm("srvConnection.access.denied.path", params)
            : tm("srvConnection.access.denied.unclassified", params)
  return new TRPCError({
    code: "FORBIDDEN",
    message,
    cause: new DeviceRoleErrorData({ cause: DEVICE_ROLE_FORBIDDEN, reason, area, role: role.preset }, message),
  })
}
