/**
 * Loads every area's registration (`areas/<area>/register.ts[x]`). Adding an area adds no line to a shared file: drop the
 * file in its folder and it is picked up here.
 */
const modules = import.meta.glob("./*/register.{ts,tsx}", { eager: true })
export const registeredAreas = Object.keys(modules).map((path) => /^\.\/([^/]+)\//.exec(path)?.[1] ?? path)
