/**
 * Tells the Mac-side process and the server which language the interface
 * uses, so their errors, notifications and menus match it
 * (src/main/lib/i18n.ts). Mounted once in App.
 *
 * The server keeps ONE interface language: the owner's (`i18n.setLocale` writes it for everyone's errors and
 * notifications). A member device (a browser with the «Проекты» role, a team member's phone) must not write it:
 * the server refuses with FORBIDDEN, and it would not be theirs to set. Such a client keeps its own language locally.
 */
import { useEffect } from "react"
import { useLocale } from "./i18n"
import { homeRoleOf } from "./home-gate"
import { trpc, trpcClient } from "./trpc"

export function useSyncInterfaceLocale(): void {
  const locale = useLocale()
  const me = trpc.runtimeTarget.access.me.useQuery(undefined, { retry: false, staleTime: 60_000, refetchOnWindowFocus: false })
  const role = homeRoleOf(me)
  useEffect(() => {
    void window.desktopApi?.setUiLocale?.(locale)?.catch(() => {})
    // Wait for the answer; only the owner's client (or a local profile, where the question fails) tells the server.
    if (role !== "owner") return
    void trpcClient.i18n.setLocale.mutate({ locale }).catch(() => { /* offline: sent again on the next change or launch */ })
  }, [locale, role])
}
