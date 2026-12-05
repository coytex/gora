/** «сейчас», «14:05», «вчера», «ср», «5 дек»: the short time a page row shows, in the interface language. */
export function whenLabel(value: Date | string | number | null | undefined, locale: string, now: number = Date.now()): string {
  if (value == null) return ""
  const date = new Date(value)
  const time = date.getTime()
  if (!Number.isFinite(time)) return ""
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" })
  if (now - time < 60_000 && now - time > -60_000) return rtf.format(0, "second")
  const day = (ms: number) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime() }
  const days = Math.round((day(now) - day(time)) / 86_400_000)
  if (days <= 0 && days > -1) return date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })
  if (days === 1) return rtf.format(-1, "day")
  if (days > 1 && days < 7) return date.toLocaleDateString(locale, { weekday: "short" })
  return date.toLocaleDateString(locale, { day: "numeric", month: "short" })
}
