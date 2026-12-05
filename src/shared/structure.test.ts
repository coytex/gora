import { describe, expect, it } from "vitest"
import {
  endpointKey,
  endpointSuffixMatch,
  idOfKey,
  normalizePath,
  pathShape,
  planNodeInputSchema,
  queueKey,
  reportItemInputSchema,
  resolveRef,
  serviceKey,
  tableKey,
  STRUCTURE_LIMITS,
  keyOfNode,
  linkKey,
} from "./structure"

describe("normalizePath", () => {
  it.each([
    ["/orders/:id", "/orders/{id}"],
    ["/api/v1/orders/:id{[0-9]+}/", "/api/v1/orders/{id}"],
    ["/orders/:id?", "/orders/{id}"],
    ["/orders/{id}", "/orders/{id}"],
    ["/orders/<int:id>", "/orders/{id}"],
    ["/orders/<id>", "/orders/{id}"],
    ["/orders/[id]", "/orders/{id}"],
    ["/orders/", "/orders"],
    ["//orders//list", "/orders/list"],
    ["/orders?x=1#top", "/orders"],
    ["/", "/"],
    ["", "/"],
    ["orders", "/orders"],
  ])("%s -> %s", (input, expected) => {
    expect(normalizePath(input)).toBe(expected)
  })

  it("keeps parameter names", () => {
    expect(normalizePath("/a/:userId/b/:orderId")).toBe("/a/{userId}/b/{orderId}")
  })
})

describe("pathShape", () => {
  it("erases parameter names and lowercases static segments", () => {
    expect(pathShape("/API/v1/Orders/:id")).toBe("/api/v1/orders/{}")
    expect(pathShape("/orders/{orderId}")).toBe(pathShape("/orders/:id"))
    expect(pathShape("/orders/<int:n>")).toBe("/orders/{}")
  })
  it("root stays root", () => {
    expect(pathShape("/")).toBe("/")
  })
})

describe("key builders", () => {
  it("endpointKey is case-normalised", () => {
    expect(endpointKey("post", "/Orders/:id")).toBe("endpoint:POST /orders/{}")
    expect(endpointKey("POST", "/orders/{x}")).toBe(endpointKey("post", "/ORDERS/:y"))
  })
  it("tableKey ignores case, underscores and schema", () => {
    expect(tableKey("public.Order_Items")).toBe(tableKey("orderItems"))
    expect(tableKey("order_items")).toBe("table:orderitems")
  })
  it("tableKey does not conflate plural and singular", () => {
    expect(tableKey("order")).not.toBe(tableKey("orders"))
  })
  it("serviceKey and queueKey slugify", () => {
    expect(serviceKey("api.stripe.com")).toBe("service:api-stripe-com")
    expect(queueKey("Order Created")).toBe("queue:order-created")
  })
  it("keyOfNode dispatches by kind", () => {
    expect(keyOfNode({ kind: "endpoint", name: "x", method: "GET", path: "/a/:id" })).toBe("endpoint:GET /a/{}")
    expect(keyOfNode({ kind: "table", name: "Users" })).toBe("table:users")
    expect(keyOfNode({ kind: "service", name: "Mail" })).toBe("service:mail")
    expect(keyOfNode({ kind: "queue", name: "jobs" })).toBe("queue:jobs")
  })
  it("linkKey composes", () => {
    expect(linkKey("endpoint:GET /a", "reads", "table:users")).toBe("link:endpoint:GET /a>reads>table:users")
  })
})

describe("endpointSuffixMatch", () => {
  it("matches when the code path only adds a prefix", () => {
    expect(endpointSuffixMatch(endpointKey("GET", "/orders"), endpointKey("GET", "/api/v1/orders"))).toBe(true)
    expect(endpointSuffixMatch(endpointKey("GET", "/orders/:id"), endpointKey("GET", "/api/v1/orders/:x"))).toBe(true)
  })
  it("matches equal keys", () => {
    expect(endpointSuffixMatch(endpointKey("GET", "/orders"), endpointKey("GET", "/orders"))).toBe(true)
  })
  it("does not match a different method", () => {
    expect(endpointSuffixMatch(endpointKey("POST", "/orders"), endpointKey("GET", "/api/orders"))).toBe(false)
  })
  it("does not match a partial segment", () => {
    expect(endpointSuffixMatch(endpointKey("GET", "/ders"), endpointKey("GET", "/api/orders"))).toBe(false)
  })
  it("never matches a plan root", () => {
    expect(endpointSuffixMatch(endpointKey("GET", "/"), endpointKey("GET", "/api"))).toBe(false)
  })
  it("rejects non-endpoint keys", () => {
    expect(endpointSuffixMatch("table:users", "table:users")).toBe(false)
  })
})

describe("idOfKey", () => {
  it("is stable and 17 chars", () => {
    const id = idOfKey("endpoint:GET /orders")
    expect(id).toBe(idOfKey("endpoint:GET /orders"))
    expect(id).toHaveLength(17)
    expect(id).toMatch(/^s[0-9a-f]{16}$/)
  })
  it("is distinct over a few hundred keys", () => {
    const seen = new Set<string>()
    for (let i = 0; i < 500; i++) seen.add(idOfKey(`endpoint:GET /r${i}/${(i * 7919) % 1000}/{}`))
    expect(seen.size).toBe(500)
  })
})

describe("resolveRef", () => {
  const nodes = [
    { key: "endpoint:POST /orders", kind: "endpoint" as const, name: "POST /orders", method: "POST", path: "/orders" },
    { key: "table:orderitems", kind: "table" as const, name: "order_items" },
    { key: "table:users", kind: "table" as const, name: "users" },
    { key: "service:users", kind: "service" as const, name: "users" },
  ]
  it("accepts a canonical key", () => {
    expect(resolveRef("table:users", nodes)).toBe("table:users")
  })
  it("resolves METHOD /path", () => {
    expect(resolveRef("post /orders", nodes)).toBe("endpoint:POST /orders")
    expect(resolveRef("GET /nope", nodes)).toBeNull()
  })
  it("resolves a unique bare table name across naming styles", () => {
    expect(resolveRef("orderItems", nodes)).toBe("table:orderitems")
    expect(resolveRef("order_items", nodes)).toBe("table:orderitems")
  })
  it("returns null for an ambiguous bare name", () => {
    expect(resolveRef("users", nodes)).toBeNull()
  })
  it("returns null for unknown", () => {
    expect(resolveRef("ghost", nodes)).toBeNull()
  })
})

describe("input schemas", () => {
  it("planNodeInputSchema requires method and path for an endpoint", () => {
    expect(planNodeInputSchema.safeParse({ kind: "endpoint", name: "x" }).success).toBe(false)
    expect(planNodeInputSchema.safeParse({ kind: "endpoint", name: "x", method: "GET" }).success).toBe(false)
    expect(planNodeInputSchema.safeParse({ kind: "endpoint", name: "x", method: "GET", path: "/x" }).success).toBe(true)
    expect(planNodeInputSchema.safeParse({ kind: "table", name: "users" }).success).toBe(true)
  })
  it("rejects unknown keys", () => {
    expect(planNodeInputSchema.safeParse({ kind: "table", name: "users", extra: 1 }).success).toBe(false)
    expect(planNodeInputSchema.safeParse({ kind: "table", name: "users", details: { bogus: 1 } }).success).toBe(false)
  })
  it("rejects a link kind as a node", () => {
    expect(planNodeInputSchema.safeParse({ kind: "link", name: "x" }).success).toBe(false)
  })
  it("limits lengths", () => {
    expect(planNodeInputSchema.safeParse({ kind: "table", name: "x".repeat(STRUCTURE_LIMITS.name + 1) }).success).toBe(false)
    expect(planNodeInputSchema.safeParse({ kind: "table", name: "t", summary: "s".repeat(STRUCTURE_LIMITS.summary + 1) }).success).toBe(false)
    expect(planNodeInputSchema.safeParse({ kind: "table", name: "t", summary: "s".repeat(STRUCTURE_LIMITS.summary) }).success).toBe(true)
  })
  it("reportItemInputSchema requires at least one evidence", () => {
    const base = { kind: "table", name: "users" }
    expect(reportItemInputSchema.safeParse(base).success).toBe(false)
    expect(reportItemInputSchema.safeParse({ ...base, evidence: [] }).success).toBe(false)
    expect(reportItemInputSchema.safeParse({ ...base, evidence: [{ file: "a.ts", line: 1 }] }).success).toBe(true)
    expect(reportItemInputSchema.safeParse({ ...base, evidence: [{ file: "a.ts", line: 0 }] }).success).toBe(false)
  })
  it("caps evidence count", () => {
    const ev = Array.from({ length: STRUCTURE_LIMITS.evidence + 1 }, (_, i) => ({ file: "a.ts", line: i + 1 }))
    expect(reportItemInputSchema.safeParse({ kind: "table", name: "users", evidence: ev }).success).toBe(false)
  })
})
