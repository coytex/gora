import { join } from "path"

export interface ResolveGoraUserDataPathOptions {
  appDataPath: string
  exists: (path: string) => boolean
  isSymbolicLink?: (path: string) => boolean
}

const databasePath = (userDataPath: string) =>
  join(userDataPath, "data", "agents.db")

function profileContainsSymbolicLink(
  userDataPath: string,
  isSymbolicLink: ((path: string) => boolean) | undefined,
): boolean {
  if (!isSymbolicLink) return false
  return [
    userDataPath,
    join(userDataPath, "data"),
    databasePath(userDataPath),
  ].some(isSymbolicLink)
}

/**
 * New production installs use the product identity (`Gora`). Existing builds
 * used the package name (`gora-desktop`), so keep using that durable profile
 * until an explicit, backed-up profile migration is available.
 */
export function resolveGoraUserDataPath({
  appDataPath,
  exists,
  isSymbolicLink,
}: ResolveGoraUserDataPathOptions): string {
  const canonicalPath = join(appDataPath, "Gora")
  const canonicalIsUnsafe = profileContainsSymbolicLink(
    canonicalPath,
    isSymbolicLink,
  )
  if (!canonicalIsUnsafe && exists(databasePath(canonicalPath))) {
    return canonicalPath
  }

  // Only the known Gora package-name profile is eligible. Electron's current
  // default path is intentionally not accepted because it could belong to an
  // upstream Agents identity.
  const legacyPath = join(appDataPath, "gora-desktop")
  if (
    !profileContainsSymbolicLink(legacyPath, isSymbolicLink) &&
    exists(databasePath(legacyPath))
  ) {
    return legacyPath
  }

  if (canonicalIsUnsafe) {
    throw new Error("Refusing to use a symbolic-link Gora profile")
  }
  return canonicalPath
}
