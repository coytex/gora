import { join } from "node:path"
import { createScanContext } from "../context"
import type { EndpointFact } from "../facts"
import type { ScanContext, ScanOptions } from "../types"

/** Absolute path of a fixture project under scan/__fixtures__. */
export const fixtureRoot = (name: string): string => join(__dirname, "..", "__fixtures__", name)

export const fixtureContext = (name: string, options: ScanOptions = {}): Promise<ScanContext> => createScanContext(fixtureRoot(name), options)

const ep = (method: string, path: string, over: Partial<EndpointFact> = {}): EndpointFact => ({
  key: `endpoint:${method} ${path.replace(/:[A-Za-z]+/g, "{}")}`, method, path, inCode: true, approved: false, ...over,
})

/** The server structure the next-app fixture's calls are matched against (what the structure layer would hold for its API). */
export const NEXT_APP_ENDPOINTS: EndpointFact[] = [
  ep("GET", "/api/orders"), ep("GET", "/api/orders/:id"), ep("PATCH", "/api/orders/:id"), ep("POST", "/api/orders/:id/cancel"),
  ep("DELETE", "/api/orders/:id", { inCode: false, approved: true }),
]
export const NEXT_PAGES_ENDPOINTS: EndpointFact[] = [ep("GET", "/api/posts"), ep("DELETE", "/api/posts/:slug")]
export const VITE_RR_ENDPOINTS: EndpointFact[] = [
  ep("GET", "/api/stats"), ep("GET", "/api/products"), ep("GET", "/api/products/:id"), ep("DELETE", "/api/products/:id"), ep("GET", "/api/reports"),
]
export const MONOREPO_ENDPOINTS: EndpointFact[] = [ep("GET", "/api/invoices"), ep("GET", "/api/users"), ep("POST", "/api/users/:id/ban")]
