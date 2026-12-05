/**
 * Realistic data for the links layer: the tests and the screenshot harness build their wire from these. A small shop (the layer
 * as an owner first sees it, with one of each kind of hole and a planned request) and a big product at the limits of the design
 * (400 screens, 600 requests).
 */
import type { DesignScreen } from "../../../../../shared/design"
import { buildDesignLinks, type DesignLinksInput, type DesignLinksWire, type LinksRequestIn, type LinksTableIn, type LinksTableLinkIn } from "../../../../../shared/design-links"

const STATES = ["ready", "loading", "empty", "error", "edge"].map((id) => ({ id }))
export const screenOf = (slug: string, name: string, over: Partial<DesignScreen> = {}): DesignScreen => ({
  key: `screen:web/${slug}`, name, route: `/${slug.replace(/\./g, "/")}`, purpose: "", regions: [], states: STATES, data: [], actions: [], ...over,
})
/** `path` as the design writes it (":id"); the structure shows the parameter as "{id}" and keys it as "{}". */
export const requestOf = (method: string, path: string, over: Partial<LinksRequestIn> = {}): LinksRequestIn => ({
  key: `endpoint:${method} ${path.replace(/:[a-z]+/g, "{}")}`, method, path: path.replace(/:([a-z]+)/g, "{$1}"), inCode: true, inPlan: false, planState: null, ...over,
})
const tableOf = (name: string, over: Partial<LinksTableIn> = {}): LinksTableIn => ({ key: `table:${name}`, name, inCode: true, inPlan: false, ...over })
const linkOf = (request: string, table: string, relation: "reads" | "writes", planned = false): LinksTableLinkIn => ({ request, table: `table:${table}`, relation, planned })
const mutate = (id: string, label: string, calls: string, over: Record<string, unknown> = {}) => ({ id, kind: "mutate" as const, label, calls, onSuccess: "Updated", onError: "Message in the row", ...over })

export function shopInput(): DesignLinksInput {
  const orders = requestOf("GET", "/api/orders")
  const order = requestOf("GET", "/api/orders/:id")
  const create = requestOf("POST", "/api/orders")
  const cancel = requestOf("POST", "/api/orders/:id/cancel")
  const refund = requestOf("POST", "/api/orders/:id/refund", { inCode: false, inPlan: true, planState: "proposed" })
  const customers = requestOf("GET", "/api/customers")
  const customer = requestOf("GET", "/api/customers/:id")
  const products = requestOf("GET", "/api/products")
  const stock = requestOf("PATCH", "/api/products/:id/stock")
  const pay = requestOf("POST", "/api/payments")
  const invoices = requestOf("GET", "/api/invoices", { inCode: false, inPlan: true, planState: "approved" })
  const login = requestOf("POST", "/api/auth/login")
  const health = requestOf("GET", "/api/health")
  const webhook = requestOf("POST", "/api/webhooks/stripe")
  const requests = [orders, order, create, cancel, refund, customers, customer, products, stock, pay, invoices, login, health, webhook]
  const screens: DesignScreen[] = [
    screenOf("orders.list", "Orders", { data: [{ id: "orders", reads: "endpoint:GET /api/orders" }], actions: [
      mutate("cancel", "Cancel order", "endpoint:POST /api/orders/:id/cancel"),
      mutate("refund", "Refund", "endpoint:POST /api/orders/:id/refund", { planned: true }),
      { id: "open", kind: "navigate", label: "Open", to: "screen:web/orders.detail" },
    ] }),
    screenOf("orders.detail", "Order", { data: [{ id: "order", reads: "endpoint:GET /api/orders/:id" }, { id: "customer", reads: "endpoint:GET /api/customers/:id" }], actions: [
      mutate("pay", "Take payment", "endpoint:POST /api/payments"),
      mutate("cancel", "Cancel order", "endpoint:POST /api/orders/:id/cancel"),
    ] }),
    screenOf("orders.new", "New order", { data: [{ id: "products", reads: "endpoint:GET /api/products" }, { id: "customers", reads: "endpoint:GET /api/customers" }], actions: [
      mutate("create", "Create order", "endpoint:POST /api/orders"),
      { id: "note", kind: "mutate", label: "Add a note" } as never,
    ] }),
    screenOf("customers.list", "Customers", { data: [{ id: "customers", reads: "endpoint:GET /api/customers" }] }),
    screenOf("customers.detail", "Customer", { data: [{ id: "customer", reads: "endpoint:GET /api/customers/:id" }, { id: "orders", reads: "endpoint:GET /api/orders" }] }),
    screenOf("products.list", "Products", { data: [{ id: "products", reads: "endpoint:GET /api/products" }], actions: [mutate("stock", "Set stock", "endpoint:PATCH /api/products/:id/stock")] }),
    screenOf("billing", "Billing", { data: [{ id: "invoices", reads: "endpoint:GET /api/invoices", planned: true }, { id: "reports", reads: "endpoint:GET /api/reports", planned: true }] }),
    screenOf("login", "Sign in", { actions: [mutate("login", "Sign in", "endpoint:POST /api/auth/login")] }),
    screenOf("settings", "Settings", { actions: [{ id: "theme", kind: "local", label: "Theme", localReason: "Only the look of this screen changes" }] }),
  ]
  const tables = [tableOf("orders"), tableOf("customers"), tableOf("products"), tableOf("payments"), tableOf("sessions"), tableOf("refunds", { inCode: false, inPlan: true }), tableOf("audit_log")]
  const tableLinks: LinksTableLinkIn[] = [
    linkOf(orders.key, "orders", "reads"), linkOf(order.key, "orders", "reads"), linkOf(order.key, "customers", "reads"), linkOf(create.key, "orders", "writes"), linkOf(create.key, "products", "reads"),
    linkOf(cancel.key, "orders", "writes"), linkOf(cancel.key, "audit_log", "writes"), linkOf(refund.key, "refunds", "writes", true), linkOf(refund.key, "payments", "reads", true),
    linkOf(customers.key, "customers", "reads"), linkOf(customer.key, "customers", "reads"), linkOf(products.key, "products", "reads"), linkOf(stock.key, "products", "writes"), linkOf(stock.key, "audit_log", "writes"),
    linkOf(pay.key, "payments", "writes"), linkOf(pay.key, "orders", "writes"), linkOf(login.key, "sessions", "writes"), linkOf(login.key, "customers", "reads"), linkOf(webhook.key, "payments", "writes"),
  ]
  return { screens, requests, tables, tableLinks }
}

export const shopWire = (over: Partial<DesignLinksInput> = {}): DesignLinksWire => buildDesignLinks({ ...shopInput(), ...over })

/** 400 screens in 25 sections and 600 requests in 60 resources, as a busy product has them. */
export function bigInput(): DesignLinksInput {
  const requests: LinksRequestIn[] = []
  for (let i = 0; i < 600; i++) requests.push(requestOf(["GET", "POST", "PUT", "DELETE"][i % 4]!, `/api/res${i % 60}/item${i}`, { inCode: i % 7 !== 0, inPlan: i % 7 === 0, planState: i % 7 === 0 ? "proposed" : null }))
  const tables = Array.from({ length: 80 }, (_, i) => tableOf(`t${i}`))
  const tableLinks: LinksTableLinkIn[] = []
  requests.forEach((r, i) => {
    tableLinks.push(linkOf(r.key, `t${i % 80}`, i % 4 === 0 ? "reads" : "writes"))
    if (i % 3 === 0) tableLinks.push(linkOf(r.key, `t${(i * 7) % 80}`, "reads"))
  })
  const screens: DesignScreen[] = []
  for (let i = 0; i < 400; i++) {
    const own = [0, 1, 2, 3, 4, 5].map((k) => requests[(i * 11 + k * 37) % 600]!)
    screens.push(screenOf(`sec${i % 25}.page${i}`, `Screen ${i}`, {
      data: own.slice(0, 3).map((r, k) => ({ id: `d${k}`, reads: r.key })),
      actions: own.slice(3).map((r, k) => mutate(`a${k}`, `Action ${k}`, r.key, i % 50 === 0 && k === 0 ? { planned: true } : {})),
    }))
  }
  return { screens, requests, tables, tableLinks }
}
