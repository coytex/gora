import { CursorIcon } from "./icons"
import { AcpAgentGlyph, BRAND_MARKS } from "./brand-icons"
import { brandFromText, type ProviderBrandId } from "../../../shared/provider-brands"

/** The logo of a provider brand: vendored marks (brand-icons.tsx) plus the Cursor mark the app already had. */
export function ProviderBrandMark({ brand, className }: { brand: ProviderBrandId; className?: string }) {
  if (brand === "cursor") return <CursorIcon className={className} aria-hidden />
  const Mark = BRAND_MARKS[brand]
  return <Mark className={className} />
}

/** An ACP agent's spec brand key (`grok` is xAI's mark); the keys without a vendored mark fall to the text match, then the drawn glyph. */
const ACP_BRAND_ALIAS: Record<string, ProviderBrandId> = { qwen: "qwen", grok: "xai" }

export function acpAgentBrand(agent: { brand?: string | null; label?: string | null }): ProviderBrandId | null {
  const key = agent.brand?.trim().toLowerCase()
  if (key && ACP_BRAND_ALIAS[key]) return ACP_BRAND_ALIAS[key]!
  // A spec brand with no official mark here (opencode, antigravity) stays a glyph: no logo is drawn from memory.
  if (key) return null
  return brandFromText(agent.label)
}

/** The mark of an ACP agent in a picker row: its brand, else a plain glyph. */
export function AcpAgentMark({ agent, className }: { agent: { brand?: string | null; label?: string | null }; className?: string }) {
  const brand = acpAgentBrand(agent)
  return brand ? <ProviderBrandMark brand={brand} className={className} /> : <AcpAgentGlyph className={className} />
}
