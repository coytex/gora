/** The address of a screen in the project's running preview: the preview's own origin with the screen's route. Null when there is no usable origin. */
export function screenPreviewUrl(previewUrl: string | null | undefined, route: string): string | null {
  if (!previewUrl) return null
  try {
    const base = new URL(previewUrl)
    if (base.protocol !== "http:" && base.protocol !== "https:") return null
    // the route is a path of the app (it may hold :id or [id] as written); it never leaves the preview's origin
    const url = new URL(route.startsWith("/") ? route : `/${route}`, base.origin)
    if (url.origin !== base.origin) return null
    return url.toString()
  } catch {
    return null
  }
}

/** A route with a parameter in it (`/orders/:id`, `/orders/[id]`, `/orders/{id}`): the preview opens it as it is written. */
export const routeHasParams = (route: string): boolean => /(?:^|\/)(?::[A-Za-z_]|\[|\{)/.test(route)
