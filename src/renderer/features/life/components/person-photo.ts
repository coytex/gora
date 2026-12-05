/** Profile photo helpers: downscale before upload; last-interaction labels. */

import { currentIntlLocale, translate } from "../../../lib/i18n"

const MAX_SIDE = 1024

/** Downscale to ≤1024 px JPEG before sending (photos from phones are large). */
export async function downscaleImage(file: File): Promise<{ base64: string; mime: string }> {
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement("canvas")
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  const dataUrl = canvas.toDataURL("image/jpeg", 0.88)
  return { base64: dataUrl.slice(dataUrl.indexOf(",") + 1), mime: "image/jpeg" }
}

/** «звонок · 3 дн. назад» */
export function interactionLabel(last: { type: string; happenedAt: Date | string | number }, now = Date.now()): string {
  const at = new Date(last.happenedAt).getTime()
  const days = Math.floor((now - at) / 86_400_000)
  const when = days <= 0 ? translate("life.interaction.today") : days === 1 ? translate("life.interaction.yesterday") : days < 30 ? translate("life.interaction.daysAgo", { count: days }) : new Date(at).toLocaleDateString(currentIntlLocale(), { day: "numeric", month: "short" })
  const kind = ["call", "meet", "message", "note"].includes(last.type) ? translate(`life.interaction.kind.${last.type}`) : last.type
  return `${kind} · ${when}`
}
