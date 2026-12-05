/**
 * Golden files: the expected output of an extractor on a fixture, checked in under __tests__/golden/<name>.json.
 * `UPDATE_GOLDEN=1 npm test <path>` writes them; without it a missing or different file fails the test. Review the diff before committing.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { expect } from "vitest"

export function expectGolden(name: string, value: unknown): void {
  const file = join(__dirname, "golden", `${name}.json`)
  const text = JSON.stringify(value, null, 2) + "\n"
  if (process.env.UPDATE_GOLDEN === "1") {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
    return
  }
  if (!existsSync(file)) throw new Error(`Golden file ${name}.json is missing: run with UPDATE_GOLDEN=1, then review it`)
  expect(JSON.parse(text)).toEqual(JSON.parse(readFileSync(file, "utf8")))
}
