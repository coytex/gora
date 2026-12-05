import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { parseLimitError } from "../../../../../shared/usage-limits-parse"
import { kimiTurnErrorText, parseKimiTurnError, readKimiTurnError } from "../kimi-turn-error"

const QUOTA = `2026-11-30T20:43:17.021Z WARN  llm request failed  turnStep=1.1 model=kimi-code/k3.1-pro errorName=APIProviderQuotaExhaustedError errorMessage="You've reached your monthly usage limit for this billing cycle. Your quota will reset in the next cycle." statusCode=429 diagnostics="{\\"requestId\\":\\"x\\"}"`

describe("Kimi's own record of a refused turn", () => {
  it("reads the provider's message, its name and status from the last failed request", () => {
    const error = parseKimiTurnError(`2026-11-30T20:40:00.000Z INFO  started\n${QUOTA}\n2026-11-30T20:43:18.000Z INFO  turn ended\n`)
    expect(error).toMatchObject({ name: "APIProviderQuotaExhaustedError", statusCode: 429, message: expect.stringContaining("monthly usage limit") })
    expect(kimiTurnErrorText(error!)).toMatch(/^Kimi: You've reached your monthly usage limit/)
  })

  it("ignores a failure from before this turn and a log without one", () => {
    expect(parseKimiTurnError(QUOTA, Date.parse("2026-11-30T20:50:00Z"))).toBeNull()
    expect(parseKimiTurnError("2026-11-30T20:40:00.000Z INFO  nothing\n")).toBeNull()
  })

  it("the monthly and 5-hour quota texts are usage limits, so the engine is marked limited", () => {
    for (const text of ["You've reached your monthly usage limit for this billing cycle.", "You've reached your 5-hour usage limit.", "You've reached your usage limit."]) {
      expect(parseLimitError(text, { now: Date.now() })).toMatchObject({ kind: "usage" })
    }
  })

  describe("on disk", () => {
    let home: string
    afterEach(() => { if (home) rmSync(home, { recursive: true, force: true }) })
    it("finds the session's log under any working directory and refuses a malformed id", () => {
      home = mkdtempSync(join(tmpdir(), "kimi-home-"))
      const logs = join(home, "sessions", "wd_x_1", "session_25ff1dcb-ddbf", "logs")
      mkdirSync(logs, { recursive: true })
      writeFileSync(join(logs, "kimi-code.log"), `${QUOTA}\n`)
      expect(readKimiTurnError("25ff1dcb-ddbf", 0, home)?.statusCode).toBe(429)
      expect(readKimiTurnError("../etc", 0, home)).toBeNull()
      expect(readKimiTurnError("missing-session-id", 0, home)).toBeNull()
    })
  })
})
