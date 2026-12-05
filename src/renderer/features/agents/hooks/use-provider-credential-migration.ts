import { translate } from "../../../lib/i18n"
import { useAtom, useAtomValue } from "jotai"
import { useEffect, useRef, useState } from "react"
import {
  codexApiKeyAtom,
  cursorApiKeyAtom,
  customClaudeConfigAtom,
} from "../../../lib/atoms"
import { trpc } from "../../../lib/trpc"

function readLegacyStorage<T>(key: string, fallback: T): T {
  if (typeof window === "undefined") return fallback
  try {
    const raw = window.localStorage.getItem(key)
    return raw === null ? fallback : (JSON.parse(raw) as T)
  } catch {
    return fallback
  }
}

/**
 * Moves historical renderer-local provider secrets into encrypted main-process
 * storage. The legacy values are cleared only after the encrypted write wins.
 */
export function useProviderCredentialMigration(): {
  complete: boolean
  error: string | null
} {
  const [legacyCursorKey, setLegacyCursorKey] = useAtom(cursorApiKeyAtom)
  const [legacyCodexKey, setLegacyCodexKey] = useAtom(codexApiKeyAtom)
  const legacyCustomModel = useAtomValue(customClaudeConfigAtom)
  const [, setLegacyCustomModel] = useAtom(customClaudeConfigAtom)
  const [complete, setComplete] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const started = useRef(false)
  const migration = trpc.providers.migrateLegacy.useMutation()
  const utils = trpc.useUtils()

  useEffect(() => {
    if (started.current) return
    started.current = true
    // atomWithStorage can still expose its initial value during the first
    // effect. Read the mounted renderer's storage directly so migration cannot
    // miss a credential and permanently skip itself.
    const storedCursorKey = readLegacyStorage(
      "cursor:api-key",
      legacyCursorKey,
    )
    const storedCodexKey = readLegacyStorage(
      "onboarding:codex-api-key",
      legacyCodexKey,
    )
    const storedCustomModel = readLegacyStorage(
      "agents:claude-custom-config",
      legacyCustomModel,
    )
    const hasLegacySecret = Boolean(
      storedCursorKey.trim() ||
        storedCodexKey.trim() ||
        storedCustomModel.token.trim(),
    )
    if (!hasLegacySecret) {
      setComplete(true)
      return
    }

    void migration
      .mutateAsync({
        ...(storedCursorKey.trim()
          ? { cursorApiKey: storedCursorKey.trim() }
          : {}),
        ...(storedCodexKey.trim()
          ? { codexApiKey: storedCodexKey.trim() }
          : {}),
        ...(storedCustomModel.token.trim()
          ? {
              customModel: {
                model: storedCustomModel.model,
                baseUrl: storedCustomModel.baseUrl,
                token: storedCustomModel.token,
              },
            }
          : {}),
      })
      .then(async ({ status }) => {
        if (
          storedCursorKey.trim() &&
          status.providers.cursor.configured
        ) {
          setLegacyCursorKey("")
        }
        if (
          storedCodexKey.trim() &&
          status.providers.codex.configured
        ) {
          setLegacyCodexKey("")
        }
        if (
          storedCustomModel.token.trim() &&
          status.customModel
        ) {
          setLegacyCustomModel({
            model: storedCustomModel.model,
            baseUrl: storedCustomModel.baseUrl,
            token: "",
          })
        }
        await utils.providers.status.invalidate()
        setComplete(true)
      })
      .catch((cause) => {
        setError(
          cause instanceof Error
            ? cause.message
            : translate("chat.credentialMigration.failed"),
        )
      })
  }, [
    legacyCodexKey,
    legacyCursorKey,
    legacyCustomModel,
    migration,
    setLegacyCodexKey,
    setLegacyCursorKey,
    setLegacyCustomModel,
    utils,
  ])

  return { complete, error }
}
