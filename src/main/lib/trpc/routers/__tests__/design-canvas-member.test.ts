/**
 * The design canvas reads and Figma import for a team member (the project guard and the owner-only mechanism):
 *  - decideDeviceProcedure applies `ownerOnly` to writes only, so the owner's token status, the inbox, the link outline, the import
 *    progress and the report are classed as writes: a member and an observer are refused them, the owner is not;
 *  - the four reads a member may reach (canvasRev, canvasMedia, canvasLinkChecks, designFigma.fontCss) go through `projectOf`, which
 *    runs `assertDevicePath` on the project folder (the member-denial test checks that on the real router and database);
 *  - their inputs cannot name a path: the media ref is a strict `media/<name>.<ext>` pattern, the font files a 12-hex name.
 */
import { describe, expect, it } from "vitest"
import { DEVICE_PROCEDURE_AREAS } from "../../../../../shared/device-role-map"
import { decideDeviceProcedure } from "../../../../../shared/device-roles"
import { effectiveDeviceRole } from "../../../../../shared/members"
import { readCanvasMedia } from "../../../design/canvas-store"

const owner = effectiveDeviceRole({ role: "owner", terminalEnabled: true }, { preset: "owner" })
const roles = {
  member: effectiveDeviceRole({ role: "member", terminalEnabled: false }, { preset: "owner" }),
  "member with terminal": effectiveDeviceRole({ role: "member", terminalEnabled: true }, { preset: "owner" }),
  observer: effectiveDeviceRole({ role: "observer", terminalEnabled: false }, { preset: "owner" }),
}

const OWNER_ONLY = ["tokenStatus", "inboxList", "inboxOutline", "linkOutline", "importProgress", "report"].map((n) => `designFigma.${n}`)
const MEMBER_READS = ["design.canvasRev", "design.canvasMedia", "design.canvasLinkChecks", "designFigma.fontCss"]

describe("design canvas and Figma import: who may call what", () => {
  it("keeps the owner's Figma token status, inbox, link outline, import progress and report off every non-owner role", () => {
    for (const path of OWNER_ONLY) {
      const spec = DEVICE_PROCEDURE_AREAS[path]!
      expect(spec, path).toMatchObject({ access: "write", ownerOnly: true })
      expect(decideDeviceProcedure(owner, spec).allowed, `${path} owner`).toBe(true)
      for (const [name, role] of Object.entries(roles)) expect(decideDeviceProcedure(role, spec), `${path} ${name}`).toMatchObject({ allowed: false, reason: "owner-only" })
    }
  })

  it("leaves the project-scoped reads to a member and an observer", () => {
    for (const path of MEMBER_READS) {
      const spec = DEVICE_PROCEDURE_AREAS[path]!
      expect(spec.access, path).toBe("read")
      for (const role of Object.values(roles)) expect(decideDeviceProcedure(role, spec).allowed, path).toBe(true)
    }
  })

  it("no media ref can leave the canvas media folder", async () => {
    for (const ref of ["../../etc/passwd", "media/../../x.png", "media/..%2Fx.png", "/etc/passwd", "media/.hidden.png", "media/a/b.png", "media/a.png\0.txt"]) {
      expect(await readCanvasMedia("/nonexistent-root", ref), ref).toBeNull()
    }
  })
})
