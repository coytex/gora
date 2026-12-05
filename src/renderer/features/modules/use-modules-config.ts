import { useCallback, useEffect } from "react"
import { useSetAtom } from "jotai"
import { toast } from "sonner"
import { trpc } from "../../lib/trpc"
import type { ModulesConfig, ModulesConfigPatch } from "../../../shared/modules"
import { modulesConfigAtom } from "./modules-state"

export type ModulesPatch = Omit<ModulesConfigPatch, "baseRevision">

/** What the server will store for a patch, so the screen can show it before the answer. */
export function applyModulesPatch(config: ModulesConfig, patch: ModulesPatch): ModulesConfig {
  const modules = { ...config.modules }
  for (const [id, state] of Object.entries(patch.modules ?? {})) {
    if (state === "off") modules[id as keyof typeof modules] = "off"
    else delete modules[id as keyof typeof modules]
  }
  return { ...config, modules, rail: patch.rail === undefined ? config.rail : patch.rail }
}

const isConflict = (error: unknown) => (error as { data?: { code?: string } } | null)?.data?.code === "CONFLICT"

const QUERY_OPTIONS = { staleTime: 30_000, refetchOnWindowFocus: true } as const

// Saves go one after another so each carries the revision the previous one produced.
let queue: Promise<unknown> = Promise.resolve()
let pending = 0

/**
 * The shared modules config (server) and a saver. A change shows at once (optimistic) and goes to the server with the
 * revision it was made on; if another device saved in between (CONFLICT) it is re-read and sent once more.
 */
export function useModulesConfig() {
  const utils = trpc.useUtils()
  const query = trpc.modules.config.useQuery(undefined, QUERY_OPTIONS)
  const mutation = trpc.modules.setConfig.useMutation()
  const { mutateAsync } = mutation

  const save = useCallback((patch: ModulesPatch): Promise<ModulesConfig | null> => {
    const current = utils.modules.config.getData()
    if (current) utils.modules.config.setData(undefined, applyModulesPatch(current, patch))
    pending++
    const run = async (): Promise<ModulesConfig | null> => {
      try {
        const revision = utils.modules.config.getData()?.revision ?? (await utils.modules.config.fetch()).revision
        let saved: ModulesConfig
        try {
          saved = (await mutateAsync({ ...patch, baseRevision: revision })) as ModulesConfig
        } catch (error) {
          if (!isConflict(error)) throw error
          const fresh = await utils.modules.config.fetch()
          saved = (await mutateAsync({ ...patch, baseRevision: fresh.revision })) as ModulesConfig
        }
        // Later changes already on screen stay; only the revision moves on.
        if (pending <= 1) utils.modules.config.setData(undefined, saved)
        else utils.modules.config.setData(undefined, (data) => (data ? { ...data, revision: saved.revision, updatedAt: saved.updatedAt } : saved))
        return saved
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error))
        await utils.modules.config.invalidate()
        return null
      } finally {
        pending--
      }
    }
    const result = queue.then(run, run)
    queue = result
    return result
  }, [utils, mutateAsync])

  return { config: query.data ?? null, isLoading: query.isLoading, isError: query.isError, save }
}

/**
 * Mounted once by the layout: keeps `modulesConfigAtom` current and refetches when the server says the config changed
 * (`modules:changed`), after a reconnect, and when the window is focused again.
 */
export function useModulesConfigSync() {
  const utils = trpc.useUtils()
  const setConfig = useSetAtom(modulesConfigAtom)
  const query = trpc.modules.config.useQuery(undefined, QUERY_OPTIONS)
  useEffect(() => { if (query.data) setConfig(query.data) }, [query.data, setConfig])
  useEffect(() => {
    const refetch = () => void utils.modules.config.invalidate()
    const offChanged = window.desktopApi?.onModulesChanged?.(refetch)
    const offResync = window.desktopApi?.onRuntimeEventsResync?.(refetch)
    return () => { offChanged?.(); offResync?.() }
  }, [utils])
}
