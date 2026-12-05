/**
 * The connection data of WhatsApp Business through the official Cloud API (Meta Graph API). Only non-secret values live
 * here (JSON on the connection row). The access token, the app secret and the webhook verify token are plugin secrets
 * of the vault (source `whatsapp-business`): they never appear in settings, logs or answers to the screen.
 */
import { z } from "zod"

export const WA_SECRET_SOURCE = "whatsapp-business"
export const WA_SECRETS = ["access_token", "app_secret", "verify_token"] as const
export type WaSecretName = (typeof WA_SECRETS)[number]

/** Graph API version used when the owner has not chosen one (the current one in Meta's docs when this was written). */
export const DEFAULT_API_VERSION = "v27.0"
export const WEBHOOK_PATH = "/whatsapp/webhook"

const httpsUrl = z.string().max(300).refine((value) => value === "" || /^https:\/\/[^\s/]+(\/[^\s?#]*)?$/i.test(value))

export const waConfigSchema = z.object({
  /** The business phone number's id (not the number itself). */
  phoneNumberId: z.string().regex(/^(\d{5,32})?$/),
  /** The WhatsApp Business Account id (needed to look up message templates). */
  wabaId: z.string().regex(/^(\d{5,32})?$/),
  /** Where Gora is reachable from the internet over HTTPS (no path); the webhook URL for Meta is built from it. */
  publicBaseUrl: httpsUrl,
  apiVersion: z.string().regex(/^v\d{1,2}\.\d{1,2}$/),
  /** One approved utility template the owner may send by hand when the 24-hour window is closed (never marketing). */
  template: z.object({ name: z.string().regex(/^[a-z0-9_]{1,200}$/), language: z.string().regex(/^[a-z]{2,3}(_[A-Z]{2})?$/) }).nullable(),
})
export type WaConfig = z.infer<typeof waConfigSchema>
export const waConfigPatchSchema = waConfigSchema.partial()

export const DEFAULT_WA_CONFIG: WaConfig = { phoneNumberId: "", wabaId: "", publicBaseUrl: "", apiVersion: DEFAULT_API_VERSION, template: null }

export function normalizeConfig(raw: unknown): WaConfig {
  const source = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {}
  const merged: Record<string, unknown> = { ...DEFAULT_WA_CONFIG }
  for (const key of Object.keys(DEFAULT_WA_CONFIG) as Array<keyof WaConfig>) {
    if (!(key in source)) continue
    const field = waConfigSchema.shape[key].safeParse(source[key])
    if (field.success) merged[key] = field.data
  }
  return merged as WaConfig
}

/** The URL to paste into Meta's webhook settings, or null while there is no public HTTPS base URL. */
export function webhookUrl(config: Pick<WaConfig, "publicBaseUrl">): string | null {
  const base = config.publicBaseUrl.trim().replace(/\/+$/, "")
  return /^https:\/\//i.test(base) ? `${base}${WEBHOOK_PATH}` : null
}

const SECRET_FORMATS: Record<WaSecretName, RegExp> = {
  access_token: /^[A-Za-z0-9_.\-]{20,1024}$/,
  app_secret: /^[0-9a-fA-F]{32}$/,
  verify_token: /^[A-Za-z0-9_.\-]{8,128}$/,
}
export const isValidSecret = (name: WaSecretName, value: string): boolean => SECRET_FORMATS[name].test(value)
