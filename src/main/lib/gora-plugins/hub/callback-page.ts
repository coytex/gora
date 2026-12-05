/** The page the owner's browser lands on after a plugin's provider sent it back: static, nothing from the request in it. */
import type { ServerResponse } from "node:http"
import { tm } from "../../i18n"

export const callbackPage = (ok: boolean): string => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>Gora</title><style>body{font:16px system-ui,sans-serif;margin:0;min-height:100vh;display:grid;place-items:center;background:#0b1220;color:#e8eefc}main{text-align:center;padding:24px}b{display:block;font-size:20px;margin-bottom:8px}</style></head><body><main><b>${ok ? tm("srvMisc.pluginOauth.doneTitle") : tm("srvMisc.pluginOauth.failTitle")}</b>${ok ? tm("srvMisc.pluginOauth.doneText") : tm("srvMisc.pluginOauth.failText")}</main></body></html>`

export function sendCallbackPage(res: ServerResponse, status: number, ok: boolean): void {
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'", "x-content-type-options": "nosniff",
  })
  res.end(callbackPage(ok))
}
