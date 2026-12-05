/**
 * The web session singletons: the target of the logged-in server and the event hub. Created once after login
 * (main.tsx calls `startWebRuntime(login)` before the renderer is imported).
 */
import { createWebTarget, type WebTarget } from "./target"
import { EventHub } from "./events"
import { clearStoredLogin, setLogin, type WebLogin } from "./session"

let target: WebTarget | null = null
export const eventHub = new EventHub()

export const REVOKED_FLAG = "gora-web:revoked"

/** A revoked or expired session: forget the stored login and reload into the login screen (which says why). Once per 15 s, so a server that keeps answering 401 cannot loop the page. */
function handleRevoked(): boolean {
  try {
    const last = Number(sessionStorage.getItem(REVOKED_FLAG) ?? 0)
    if (last && Date.now() - last < 15_000) return false
    sessionStorage.setItem(REVOKED_FLAG, String(Date.now()))
    clearStoredLogin()
    setTimeout(() => location.reload(), 0)
    return true
  } catch {
    return false
  }
}

export function startWebRuntime(login: WebLogin): WebTarget {
  setLogin(login)
  target?.stop()
  target = createWebTarget({ login, onRevoked: handleRevoked })
  target.start()
  return target
}

export function getWebTarget(): WebTarget {
  if (!target) throw new Error("[web] the session is not started: call startWebRuntime(login) before importing the renderer")
  return target
}
