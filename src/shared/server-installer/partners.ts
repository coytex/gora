/**
 * Hosting partners shown on screen 4a (design §7, question 9). The list lives in the build: edit this file to
 * change it. Links open in the system browser and the app never touches payment data. `partnerLink` is true for
 * every entry, so the "partner link" label is always shown; `referral` stays null until the owner supplies real
 * referral URLs (none are in the design).
 */
export interface HostingPartner {
  id: string
  name: string
  url: string
  /** `ru`: pays from a Russian card; `intl`: international provider. */
  region: "ru" | "intl"
  partnerLink: true
  referral: string | null
}

export const HOSTING_PARTNERS: readonly HostingPartner[] = [
  { id: "timeweb", name: "Timeweb Cloud", url: "https://timeweb.cloud/", region: "ru", partnerLink: true, referral: null },
  { id: "selectel", name: "Selectel", url: "https://selectel.ru/services/cloud/servers/", region: "ru", partnerLink: true, referral: null },
  { id: "hetzner", name: "Hetzner Cloud", url: "https://www.hetzner.com/cloud/", region: "intl", partnerLink: true, referral: null },
]

/** The link the app opens: the referral URL when there is one, otherwise the plain site. */
export function partnerHref(partner: HostingPartner): string {
  return partner.referral ?? partner.url
}
