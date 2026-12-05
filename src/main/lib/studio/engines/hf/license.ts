/**
 * Студия engines, add from Hugging Face: a repo's licence from its card, and whether it allows commercial use. Conservative:
 * only a recognised permissive licence is `true`, only a recognised non-commercial one `false`; everything else (other,
 * unknown, custom terms, gated research licences, copyleft with conditions) is `null`, shown as a badge for the owner to read.
 */
import type { HfRepoInfo } from "./api"

const PERMISSIVE = new Set([
  "apache-2.0", "mit", "bsd", "bsd-2-clause", "bsd-3-clause", "bsd-3-clause-clear", "cc0-1.0", "cc-by-4.0", "cc-by-3.0", "cc-by-sa-4.0", "cc-by-sa-3.0",
  "unlicense", "isc", "zlib", "wtfpl", "afl-3.0", "ofl-1.1", "openrail", "openrail++", "creativeml-openrail-m", "bigscience-openrail-m", "bigscience-bloom-rail-1.0",
  "artistic-2.0", "bsl-1.0", "postgresql", "ecl-2.0", "mpl-2.0",
])

export function licenseOf(info: Pick<HfRepoInfo, "license" | "licenseName">): { license: string | null; licenseName: string | null; commercialOk: boolean | null } {
  const license = info.license?.trim().toLowerCase() || null
  const name = info.licenseName?.trim() || null
  const probe = `${license ?? ""} ${name ?? ""}`.toLowerCase()
  let commercialOk: boolean | null = null
  if (/(^|[^a-z])(nc|non-?commercial|noncommercial|research-?only|academic)([^a-z]|$)|-nc-|-nc$/.test(probe)) commercialOk = false
  else if (license && PERMISSIVE.has(license)) commercialOk = true
  return { license, licenseName: name, commercialOk }
}
