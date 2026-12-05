import { describe, expect, it } from "vitest"
import { resolveGoraUserDataPath } from "../user-data-path"

const appDataPath = "/Users/example/Library/Application Support"

describe("Gora production userData resolution", () => {
  it("uses the canonical Gora profile for a new install", () => {
    expect(
      resolveGoraUserDataPath({
        appDataPath,
        exists: () => false,
      }),
    ).toBe(`${appDataPath}/Gora`)
  })

  it("keeps an existing package-name profile so history remains visible", () => {
    const existing = new Set([
      `${appDataPath}/gora-desktop/data/agents.db`,
    ])
    expect(
      resolveGoraUserDataPath({
        appDataPath,
        exists: (path) => existing.has(path),
      }),
    ).toBe(`${appDataPath}/gora-desktop`)
  })

  it("prefers an existing canonical profile over the legacy profile", () => {
    const existing = new Set([
      `${appDataPath}/Gora/data/agents.db`,
      `${appDataPath}/gora-desktop/data/agents.db`,
    ])
    expect(
      resolveGoraUserDataPath({
        appDataPath,
        exists: (path) => existing.has(path),
      }),
    ).toBe(`${appDataPath}/Gora`)
  })

  it("does not adopt an upstream Sphere or Agents profile", () => {
    const existing = new Set([
      `${appDataPath}/Agents/data/agents.db`,
      `${appDataPath}/Sphere/data/agents.db`,
    ])
    const checked: string[] = []
    expect(
      resolveGoraUserDataPath({
        appDataPath,
        exists: (path) => {
          checked.push(path)
          return existing.has(path)
        },
      }),
    ).toBe(`${appDataPath}/Gora`)
    expect(checked).not.toContain(`${appDataPath}/Agents/data/agents.db`)
    expect(checked).not.toContain(`${appDataPath}/Sphere/data/agents.db`)
  })

  it("rejects profile components that are symbolic links", () => {
    const legacyDatabase = `${appDataPath}/gora-desktop/data/agents.db`
    expect(
      resolveGoraUserDataPath({
        appDataPath,
        exists: (path) => path === legacyDatabase,
        isSymbolicLink: (path) =>
          path === `${appDataPath}/gora-desktop/data`,
      }),
    ).toBe(`${appDataPath}/Gora`)

    expect(() =>
      resolveGoraUserDataPath({
        appDataPath,
        exists: () => false,
        isSymbolicLink: (path) => path === `${appDataPath}/Gora`,
      }),
    ).toThrow(/symbolic-link Gora profile/)
  })
})
