import { idOfKey, type LinkRelation, type StructureItemView, type StructureStatus, type StructureView, type UnitView } from "../../../shared/structure"
import type { MapWire } from "./structure-map-model"

type Over = Partial<StructureItemView>

export function item(key: string, over: Over = {}): StructureItemView {
  const kind = over.kind ?? (key.startsWith("table:") ? "table" : key.startsWith("service:") ? "service" : key.startsWith("queue:") ? "queue" : key.startsWith("link:") ? "link" : "endpoint")
  return {
    id: idOfKey(key),
    key,
    kind,
    status: "draft",
    name: key.replace(/^[a-z]+:/, ""),
    summary: "",
    resource: null,
    planned: true,
    inCode: false,
    likely: false,
    planState: null,
    evidence: [],
    diff: [],
    details: {},
    editable: false,
    ...over,
  }
}

export const link = (from: string, to: string, status: StructureStatus = "draft", relation: "reads" | "writes" = "reads", over: Over = {}) =>
  item(`link:${from}>${relation}>${to}`, { kind: "link", status, details: { from, to, relation }, ...over })

export function sampleItems(): StructureItemView[] {
  return [
    item("endpoint:GET /orders", { method: "GET", path: "/orders", name: "GET /orders", status: "draft", resource: "orders", summary: "List orders", planState: "proposed" }),
    item("endpoint:POST /orders", { method: "POST", path: "/orders", name: "POST /orders", status: "live", resource: "orders", inCode: true, evidence: [{ file: "src/routes/orders.ts", line: 12 }] }),
    item("table:orders", { status: "in_work", name: "orders", resource: "orders" }),
    item("table:users", { status: "diverged", name: "users", resource: "users", diff: [{ field: "email", kind: "missing_in_code", plan: "string" }] }),
    item("service:payments", { status: "found", name: "payments", resource: null, likely: true }),
    link("endpoint:POST /orders", "table:orders", "live", "writes"),
    link("endpoint:GET /orders", "table:orders", "draft"),
    link("endpoint:GET /orders", "table:ghost", "draft"),
  ]
}

export function sampleView(over: Partial<StructureView> = {}): StructureView {
  const items = sampleItems()
  return {
    enabled: true,
    plan: { exists: true, rev: 2, approvedRev: 1, approvedAt: 1, pendingCount: 2 },
    code: { hasSnapshot: true, extractedAt: Date.now(), stale: false, stacks: ["hono"], exact: true, truncated: false, warnings: [] },
    counts: { draft: 1, live: 1, in_work: 1, diverged: 1, found: 1 },
    logic: { hasLogic: false, flows: 0, apps: 0, processes: 0, autoProcesses: false },
    resources: [{ key: "orders", label: "orders", count: 3 }, { key: "users", label: "users", count: 1 }],
    items,
    ...over,
  }
}

/** What `structure.map` returns for the sample items: an app, two modules, and the code edges between them. */
export function sampleWire(): MapWire {
  return {
    nodes: [
      { key: "app:web", kind: "app", label: "web" },
      { key: "endpoint:POST /orders", kind: "endpoint", label: "POST /orders", group: "orders" },
      { key: "endpoint:GET /orders", kind: "endpoint", label: "GET /orders", group: "orders" },
      { key: "module:services/orders", kind: "module", label: "orders", group: "services" },
      { key: "module:services/payments", kind: "module", label: "payments", group: "services" },
      { key: "table:orders", kind: "table", label: "orders" },
      { key: "service:payments", kind: "service", label: "payments" },
    ],
    edges: [
      { id: "e1", from: "app:web", to: "endpoint:POST /orders", relation: "requests", count: 1 },
      { id: "e2", from: "endpoint:POST /orders", to: "module:services/orders", relation: "calls", count: 1 },
      { id: "e3", from: "module:services/orders", to: "table:orders", relation: "writes", count: 2 },
      { id: "e4", from: "module:services/orders", to: "module:services/payments", relation: "calls", count: 1 },
      { id: "e5", from: "module:services/payments", to: "service:payments", relation: "calls", count: 1 },
    ],
  }
}

/** Tables with columns, keys and references for the data view. */
export function sampleTables(): StructureItemView[] {
  const col = (name: string, type: string, over: Record<string, unknown> = {}) => ({ name, type, ...over })
  return [
    item("table:customers", { kind: "table", name: "customers", summary: "Buyers", status: "live", planned: false, inCode: true, details: { columns: [col("id", "uuid", { primaryKey: true }), col("email", "varchar", { unique: true }), col("note", "text", { nullable: true })] } }),
    item("table:orders", { kind: "table", name: "orders", status: "live", planned: false, inCode: true, details: { columns: [col("id", "uuid", { primaryKey: true }), col("customer_id", "uuid", { ref: "customers.id" }), col("coupon_id", "uuid", { ref: "coupons.id", nullable: true })] } }),
    item("table:orderitems", { kind: "table", name: "order_items", status: "draft", details: { columns: [col("order_id", "uuid", { ref: "orders.id" }), col("sku", "varchar")] } }),
  ]
}

// ---- a project of several own services ----

/** api, billing and worker are read from code; reports (python) is found but its stack is not recognised. */
export function sampleUnits(): UnitView[] {
  return [
    {
      key: "api", name: "api", dir: "services/api", runtime: "node", stacks: ["hono", "drizzle"], recognised: true, source: "workspace", ports: [3000],
      counts: { endpoints: 3, tables: 2, queues: 1, external: 0 },
      links: [
        { to: "billing", relation: "calls", count: 3, likely: false },
        { to: "worker", relation: "publishes", count: 1, likely: false },
        // the two services seem to share a database
        { to: "billing", relation: "reads", count: 1, likely: true },
      ],
    },
    { key: "billing", name: "billing", dir: "services/billing", runtime: "node", stacks: ["express"], recognised: true, source: "compose", dependsOn: ["api"], counts: { endpoints: 2, tables: 1, queues: 0, external: 1 }, links: [] },
    { key: "worker", name: "worker", dir: "services/worker", runtime: "node", stacks: ["bullmq"], recognised: true, source: "compose", counts: { endpoints: 0, tables: 1, queues: 0, external: 0 }, links: [] },
    { key: "reports", name: "reports", dir: "services/reports", runtime: "python", stacks: ["fastapi"], recognised: false, source: "manifest", counts: { endpoints: 0, tables: 0, queues: 0, external: 0 }, links: [] },
  ]
}

const unitLink = (from: string, to: string, relation: LinkRelation, over: Over = {}) =>
  item(`link:${from}>${relation}>${to}`, { kind: "link", status: "live", planned: false, inCode: true, details: { from, to, relation }, ...over })

/** Both api and billing have a `/health`; api publishes to a queue the worker reads; billing calls an outside service. */
export function unitItems(): StructureItemView[] {
  const live: Over = { status: "live", planned: false, inCode: true }
  return [
    item("endpoint:api:GET /health", { ...live, method: "GET", path: "/health", name: "GET /health", resource: "health", unit: "api" }),
    item("endpoint:api:GET /orders", { ...live, method: "GET", path: "/orders", name: "GET /orders", resource: "orders", unit: "api" }),
    item("endpoint:api:POST /orders", { ...live, method: "POST", path: "/orders", name: "POST /orders", resource: "orders", unit: "api" }),
    item("table:api:orders", { ...live, name: "orders", unit: "api", details: { columns: [{ name: "id", type: "uuid", primaryKey: true }] } }),
    item("table:api:users", { ...live, name: "users", unit: "api" }),
    item("queue:api:order-events", { ...live, name: "order-events", unit: "api" }),
    item("endpoint:billing:GET /health", { ...live, method: "GET", path: "/health", name: "GET /health", resource: "health", unit: "billing" }),
    item("endpoint:billing:POST /charge", { ...live, method: "POST", path: "/charge", name: "POST /charge", resource: "charge", unit: "billing" }),
    item("table:billing:invoices", { ...live, name: "invoices", unit: "billing", details: { columns: [{ name: "id", type: "uuid", primaryKey: true }] } }),
    item("table:worker:jobs", { ...live, name: "jobs", unit: "worker" }),
    item("service:stripe", { ...live, name: "stripe", unit: null }),
    unitLink("endpoint:api:POST /orders", "table:api:orders", "writes"),
    unitLink("endpoint:api:POST /orders", "queue:api:order-events", "publishes"),
    unitLink("endpoint:api:POST /orders", "endpoint:billing:POST /charge", "calls"),
    unitLink("endpoint:billing:POST /charge", "service:stripe", "calls"),
  ]
}

export function unitsView(over: Partial<StructureView> = {}): StructureView {
  return sampleView({ items: unitItems(), units: sampleUnits(), plan: { exists: true, rev: 2, approvedRev: 2, approvedAt: 1, pendingCount: 0 }, ...over })
}
