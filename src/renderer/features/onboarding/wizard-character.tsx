import { useT } from "../../lib/i18n"
import { cn } from "../../lib/utils"

/**
 * The helper that stands beside every step and says one line. Its picture is a replaceable asset: drop a transparent
 * PNG (or webp / svg) named `character` into `src/renderer/assets/onboarding/` and it appears, nothing else to change.
 * Until the file exists nothing is drawn (no placeholder: a grey silhouette reads as a missing avatar).
 */
const found = import.meta.glob("../../assets/onboarding/character.{png,webp,svg}", { eager: true, query: "?url", import: "default" }) as Record<string, string>
export const CHARACTER_URL: string | null = Object.values(found)[0] ?? null

export function Character({ url = CHARACTER_URL, className }: { url?: string | null; className?: string }) {
  const t = useT()
  if (!url) return null
  return (
    <div className={cn("mb-3 flex h-[150px] items-end", className)} data-character="image">
      <img src={url} alt={t("onboarding.character.alt")} draggable={false} className="h-[144px] w-auto max-w-[200px] select-none object-contain object-bottom" style={{ imageRendering: "pixelated" }} />
    </div>
  )
}
