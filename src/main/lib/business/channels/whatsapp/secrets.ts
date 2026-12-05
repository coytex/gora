/**
 * The WhatsApp Business secrets in the owner vault (plugin variables of source `whatsapp-business`): the access
 * token of the system user, the app secret (signature check) and the webhook verify token. Values are read only here,
 * through the vault's plugin resolver, and are never returned to a client: the screen gets a fingerprint.
 */
import { deletePluginSecret, fingerprintOf, pluginSecretNames, setPluginSecret } from "../../../secrets/store"
import { resolvePluginSecrets } from "../../../secrets/resolve"
import { WA_SECRET_SOURCE, type WaSecretName } from "./config"

export interface WaSecrets {
  get(name: WaSecretName): string | null
  set(name: WaSecretName, value: string): void
  clear(name: WaSecretName): void
  has(name: WaSecretName): boolean
  fingerprint(name: WaSecretName): string | null
}

export function vaultSecrets(): WaSecrets {
  const get = (name: WaSecretName): string | null => { try { return resolvePluginSecrets(WA_SECRET_SOURCE)[name] ?? null } catch { return null } }
  return {
    get,
    set: (name, value) => setPluginSecret(WA_SECRET_SOURCE, name, value),
    clear: (name) => { deletePluginSecret(WA_SECRET_SOURCE, name) },
    has: (name) => { try { return pluginSecretNames(WA_SECRET_SOURCE).includes(name) } catch { return false } },
    fingerprint: (name) => { const value = get(name); return value ? fingerprintOf(value) : null },
  }
}
