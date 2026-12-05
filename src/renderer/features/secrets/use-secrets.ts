import { useMemo } from "react"
import { trpc } from "../../lib/trpc"

/** What `secrets.list` returns: names and tails, never a value. */
export interface SecretMeta {
  id: string
  scope: "project" | "global"
  projectId: string | null
  name: string
  last4: string
  createdAt: string | number | Date
  updatedAt: string | number | Date
  lastUsedAt: string | number | Date | null
}

/** Every secret the owner has (one cached query for all chips in the transcript). */
export function useAllSecrets() {
  const query = trpc.secrets.list.useQuery({ includeAllProjects: true }, { staleTime: 30_000, retry: false })
  const data = useMemo(() => (query.data as unknown as SecretMeta[] | undefined) ?? [], [query.data])
  return { data, ready: query.isSuccess, query }
}

/** The secret behind a `{{secret:NAME}}` chip; `ready` tells «not in the list» from «list not loaded». */
export function useSecretMeta(name: string): { meta: SecretMeta | null; ready: boolean } {
  const { data, ready } = useAllSecrets()
  const meta = useMemo(() => data.find(item => item.name === name) ?? null, [data, name])
  return { meta, ready }
}

/** Secrets visible from a project (its own and the global ones) for the composer. */
export function useSecretsForProject(projectId?: string | null) {
  const query = trpc.secrets.list.useQuery({ projectId: projectId ?? undefined }, { staleTime: 15_000, retry: false })
  const data = useMemo(() => (query.data as unknown as SecretMeta[] | undefined) ?? [], [query.data])
  return { data, query }
}

const ERROR_CODES = ["BAD_NAME", "RESERVED", "TOO_SHORT", "NO_PROJECT"] as const
export type SecretErrorCode = (typeof ERROR_CODES)[number]
/** The short code the server puts in the error message (it never echoes the value). */
export function secretErrorCode(error: unknown): SecretErrorCode | null {
  const message = error instanceof Error ? error.message : ""
  return ERROR_CODES.find(code => message.includes(code)) ?? null
}

export function secretDate(value: string | number | Date | null | undefined): Date | null {
  if (value === null || value === undefined) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}
