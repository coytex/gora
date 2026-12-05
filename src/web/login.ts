/**
 * The page before the app: turns a cookie session, a `#code=` / `#invite=` / `#token=` fragment, a pairing request or a typed
 * code into a WebLogin. Plain DOM, no React and no renderer code (it runs before the renderer is imported).
 *
 *   1. `GET /web/session`: the HttpOnly cookie is alive -> cookie-mode login (the page learns only the csrf value)
 *   2. fragment `#code=` (one-time code from the owner), `#invite=` (a member's invitation) or `#token=` (dev, header mode)
 *   3. the login screen: «Запросить доступ» shows a short code and waits for the owner's approval on the desktop; a field for
 *      a one-time code; an invitation link goes straight to the request
 *   4. a server without the web module (dev proxy) answers 404 on /web/session: the old header-mode flow (bootstrap code)
 */
import {
  LoginError,
  clearStoredLogin,
  fetchCookieSession,
  loadStoredLogin,
  loginWithToken,
  pollPairing,
  redeemBootstrapCode,
  redeemWebCode,
  startPairing,
  storeLogin,
  type PairingRequest,
  type WebLogin,
} from "./session"
import { ts } from "./shell-i18n"

const REVOKED_FLAG = "gora-web:revoked"

/** The page was reloaded because the owner revoked this session: say so once, in place of the usual hint. */
function takeRevokedNote(): boolean {
  try {
    const at = Number(sessionStorage.getItem(REVOKED_FLAG) ?? 0)
    if (!at) return false
    sessionStorage.removeItem(REVOKED_FLAG)
    return Date.now() - at < 60_000
  } catch {
    return false
  }
}

const LOGO = `<img class="gora-login-logo" src="icons/login-logo.png" alt="" width="48" height="48" />`

const FAILURES = ["invalid-code", "invalid-invite", "locked", "unreachable", "rejected", "device-limit", "denied", "expired", "unsupported"] as const

export function readFragment(hash: string): { code?: string; token?: string; invite?: string } {
  const params = new URLSearchParams(hash.replace(/^#/, ""))
  const code = params.get("code") ?? undefined
  const token = params.get("token") ?? undefined
  const invite = params.get("invite") ?? undefined
  return { ...(code ? { code } : {}), ...(token ? { token } : {}), ...(invite ? { invite } : {}) }
}

const messageOf = (error: unknown): string => {
  const kind = error instanceof LoginError ? error.kind : "rejected"
  return ts(`errors.${(FAILURES as readonly string[]).includes(kind) ? kind : "rejected"}`)
}

/** Resolve the login: cookie session, fragment, stored dev token, or the login screen. Never resolves with a login the server rejected. */
export async function ensureLogin(win: Window = window): Promise<WebLogin> {
  const label = ts("browserLabel", { platform: win.navigator.platform || "web" }).slice(0, 60)
  const fragment = readFragment(win.location.hash)
  if (fragment.code || fragment.token || fragment.invite) win.history.replaceState(null, "", win.location.pathname + win.location.search)

  // Header mode (development): a token or bootstrap code in the fragment.
  if (fragment.token) {
    try {
      const login = await loginWithToken(fragment.token)
      storeLogin(login)
      return login
    } catch {
      /* fall through */
    }
  }

  let cookieSupported = true
  try {
    const existing = await fetchCookieSession()
    if (existing) return existing
  } catch (error) {
    if (error instanceof LoginError && error.kind === "unsupported") cookieSupported = false
    // unreachable: the login screen shows the failure on the first attempt.
  }

  if (!cookieSupported) return headerModeLogin(win, label, fragment.code)

  if (fragment.code) {
    try {
      await redeemWebCode(fragment.code)
      const fresh = await fetchCookieSession()
      if (fresh) return fresh
    } catch {
      /* the screen below says what to do */
    }
  }
  return showLoginScreen(win, fragment.invite)
}

// ── Cookie mode screen ───────────────────────────────────────────────────────────────────────────────────────────

function mountCard(win: Window, html: string): { wrap: HTMLElement; card: HTMLElement } {
  const doc = win.document
  doc.getElementById("gora-boot")?.remove()
  doc.getElementById("gora-login")?.remove()
  const wrap = doc.createElement("div")
  wrap.id = "gora-login"
  wrap.innerHTML = `<div class="gora-login-card">${html}</div>`
  doc.body.appendChild(wrap)
  return { wrap, card: wrap.querySelector<HTMLElement>(".gora-login-card")! }
}

function showLoginScreen(win: Window, invite?: string): Promise<WebLogin> {
  return new Promise<WebLogin>((resolve) => {
    const finish = async (wrap: HTMLElement): Promise<boolean> => {
      const login = await fetchCookieSession().catch(() => null)
      if (!login) return false
      wrap.remove()
      resolve(login)
      return true
    }

    const revoked = takeRevokedNote()
    const form = (error = ""): void => {
      const { wrap, card } = mountCard(
        win,
        `${LOGO}<h1>${ts("login.title")}</h1>
         <p>${revoked ? ts("login.revoked") : ts("login.hint")}</p>
         <button type="button" data-act="request">${ts("login.request")}</button>
         <p class="gora-login-or">${ts("login.or")}</p>
         <form data-act="code" autocomplete="off">
           <input name="code" type="text" placeholder="${ts("login.haveCode")}" aria-label="${ts("login.haveCode")}" autocapitalize="characters" spellcheck="false" />
           <button type="submit" class="gora-login-secondary">${ts("login.connect")}</button>
         </form>
         <div class="gora-login-error" role="alert"></div>`,
      )
      const errorBox = card.querySelector<HTMLElement>(".gora-login-error")!
      errorBox.textContent = error
      const requestButton = card.querySelector<HTMLButtonElement>('[data-act="request"]')!
      const codeForm = card.querySelector<HTMLFormElement>('[data-act="code"]')!
      const input = card.querySelector<HTMLInputElement>("input")!
      requestButton.addEventListener("click", () => {
        requestButton.disabled = true
        errorBox.textContent = ""
        void pair(wrap, undefined)
      })
      codeForm.addEventListener("submit", async (event) => {
        event.preventDefault()
        if (!input.value.trim()) return
        const button = codeForm.querySelector("button")!
        button.disabled = true
        button.textContent = ts("login.checking")
        errorBox.textContent = ""
        try {
          await redeemWebCode(input.value)
          if (await finish(wrap)) return
          errorBox.textContent = ts("errors.rejected")
        } catch (failure) {
          errorBox.textContent = messageOf(failure)
        }
        button.disabled = false
        button.textContent = ts("login.connect")
      })
    }

    /** A pairing request: show the code, poll every 2 s until approved, denied or expired. */
    const pair = async (previous: HTMLElement, inviteCode: string | undefined): Promise<void> => {
      let request: PairingRequest
      try {
        request = await startPairing(inviteCode ? { invite: inviteCode } : {})
      } catch (failure) {
        previous.remove()
        form(messageOf(failure))
        return
      }
      const { wrap, card } = mountCard(
        win,
        `${LOGO}<h1>${ts("login.waitTitle")}</h1>
         <div class="gora-login-code" aria-label="${ts("login.waitTitle")}"></div>
         <p class="gora-login-wait"></p>
         <div class="gora-login-error" role="alert"></div>
         <button type="button" class="gora-login-secondary" data-act="cancel">${ts("login.cancel")}</button>`,
      )
      card.querySelector<HTMLElement>(".gora-login-code")!.textContent = request.code
      card.querySelector<HTMLElement>(".gora-login-wait")!.textContent = request.invite ? ts("login.waitInvite", { name: request.invite.memberName }) : ts("login.waitHint")
      let stopped = false
      card.querySelector('[data-act="cancel"]')!.addEventListener("click", () => {
        stopped = true
        wrap.remove()
        form()
      })
      const tick = async (): Promise<void> => {
        if (stopped) return
        try {
          const state = await pollPairing(request)
          if (stopped) return
          if (state === "approved") {
            stopped = true
            if (!(await finish(wrap))) {
              wrap.remove()
              form(ts("errors.rejected"))
            }
            return
          }
        } catch (failure) {
          if (stopped) return
          if (!(failure instanceof LoginError) || failure.kind !== "unreachable") {
            stopped = true
            wrap.remove()
            form(messageOf(failure))
            return
          }
          // The server is briefly unreachable: keep waiting.
        }
        win.setTimeout(() => void tick(), 2_000)
      }
      void tick()
    }

    if (invite) {
      const placeholder = win.document.createElement("div")
      win.document.body.appendChild(placeholder)
      void pair(placeholder, invite)
    } else form()
  })
}

// ── Header mode (development) ────────────────────────────────────────────────────────────────────────────────────

async function headerModeLogin(win: Window, label: string, code: string | undefined): Promise<WebLogin> {
  if (code) {
    try {
      const login = await redeemBootstrapCode(code, label)
      storeLogin(login)
      return login
    } catch {
      /* fall through to the stored login or the form */
    }
  }
  const stored = loadStoredLogin()
  if (stored) {
    try {
      const verified = await loginWithToken(stored.token)
      if (verified.serverId === stored.serverId && verified.profileId === stored.profileId) return stored
      clearStoredLogin()
    } catch (error) {
      // The server being down is not a reason to forget the device; a rejected token is.
      if (error instanceof LoginError && error.kind === "unreachable") return stored
      clearStoredLogin()
    }
  }
  return showBootstrapForm(win, label)
}

function showBootstrapForm(win: Window, label: string): Promise<WebLogin> {
  const { wrap, card } = mountCard(
    win,
    `${LOGO}<h1>${ts("bootstrap.title")}</h1>
     <p>${ts("bootstrap.hint")}</p>
     <form autocomplete="off">
       <input name="code" type="password" placeholder="${ts("bootstrap.placeholder")}" aria-label="${ts("bootstrap.placeholder")}" autofocus />
       <button type="submit">${ts("bootstrap.submit")}</button>
     </form>
     <div class="gora-login-error" role="alert"></div>`,
  )
  const form = card.querySelector("form")!
  const input = card.querySelector("input")!
  const button = card.querySelector("button")!
  const error = card.querySelector<HTMLElement>(".gora-login-error")!
  return new Promise<WebLogin>((resolve) => {
    form.addEventListener("submit", async (event) => {
      event.preventDefault()
      if (!input.value.trim()) return
      button.disabled = true
      button.textContent = ts("login.checking")
      error.textContent = ""
      try {
        const login = await redeemBootstrapCode(input.value, label)
        storeLogin(login)
        wrap.remove()
        resolve(login)
      } catch (failure) {
        error.textContent = messageOf(failure)
        button.disabled = false
        button.textContent = ts("bootstrap.submit")
      }
    })
  })
}
