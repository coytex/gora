import { describe, expect, it } from "vitest"
import type { MapPlane } from "./canvas/depth"
import { PLANE_ORDER } from "./canvas/depth"
import { planeOf } from "./structure-planes"
import type { DisplayNode, MapLeaf, MapNodeKind } from "./structure-map-model"

const leaf = (kind: MapNodeKind): DisplayNode => ({ id: `${kind}:x`, type: "leaf", leaf: { key: `${kind}:x`, kind, title: "x", tech: null, status: "ok", known: true, group: null, unit: null } satisfies MapLeaf })
const group = (kind: "endpoint" | "module" | "table", collapsed: boolean): DisplayNode => ({ id: `g:${kind}`, type: "group", collapsed, group: { id: `g:${kind}`, kind, label: "", members: [], status: "ok", unit: null } })
const unit = (collapsed: boolean): DisplayNode => ({ id: "unit:api", type: "unit", collapsed, unit: { id: "unit:api", key: "api", name: "api", members: [], status: "ok", planned: false, recognised: true } })

describe("planes of the map", () => {
  it("every node kind has its plane: client in front, then API, data, outside services, the floor at the back", () => {
    const planes: Record<MapNodeKind, MapPlane> = { app: "client", endpoint: "api", module: "api", table: "data", queue: "data", service: "outside" }
    for (const [kind, plane] of Object.entries(planes)) expect(planeOf(leaf(kind as MapNodeKind))).toBe(plane)
    expect(PLANE_ORDER).toEqual(["floor", "outside", "data", "api", "client"])
  })

  it("open containers are the floor; folded ones are cards on the plane of what they hold", () => {
    expect(planeOf(unit(false))).toBe("floor")
    expect(planeOf(group("endpoint", false))).toBe("floor")
    expect(planeOf(group("table", false))).toBe("floor")
    expect(planeOf(unit(true))).toBe("api")
    expect(planeOf(group("endpoint", true))).toBe("api")
    expect(planeOf(group("module", true))).toBe("api")
    expect(planeOf(group("table", true))).toBe("data")
  })
})
