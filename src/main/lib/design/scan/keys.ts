/** Names the scan gives things: a screen key for a route, a component key for a name, and the shape routes are compared by. */
import { isDotted, isSlug } from "../../../../shared/design"
import { slug } from "../../../../shared/structure"

/** `/orders/:id/edit` and `/orders/:orderId/edit` are one route: parameter names are erased, a trailing slash and the case of static parts do not matter. */
export function routeShape(route: string): string {
  const segs = route.split(/[?#]/)[0]!.split("/").filter(Boolean).map((s) => {
    if (/^:[^/]*[+*]\??$/.test(s) || /^\*/.test(s)) return "*"
    if (s.startsWith(":") || /^\[.+\]$/.test(s) || /^\{.+\}$/.test(s)) return ":"
    return s.toLowerCase()
  })
  return "/" + segs.join("/")
}

/** The slug part of the screen key a route would get: `/` -> `home`, `/orders` -> `orders`, `/orders/:id/edit` -> `orders.id.edit`. */
export function routeSlug(route: string): string {
  const parts = route.split(/[?#]/)[0]!.split("/").filter(Boolean).map((s) => slug(s.replace(/^[:*]+/, "").replace(/[+*?]+$/, "")) || "x")
  const joined = (parts.length ? parts.map((p) => p.slice(0, 40)).join(".") : "home").slice(0, 96).replace(/[.-]+$/, "")
  return isDotted(joined) ? joined : "page"
}

export const routeScreenKey = (app: string, route: string): string => `screen:${isSlug(app) ? app : slug(app) || "web"}/${routeSlug(route)}`

/** `Button` -> `button`, `OrderTable` -> `order-table`; null when nothing usable is left. */
export function componentSlug(name: string): string | null {
  const s = name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
  const out = slug(s).slice(0, 48).replace(/-+$/, "")
  return out && isSlug(out) ? out : null
}
