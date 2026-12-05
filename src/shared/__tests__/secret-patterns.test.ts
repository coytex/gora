/**
 * Key shapes the composer warns about and the desktop log redacts. The
 * samples are made up on the spot (repeated characters): no real key is, or
 * may ever be, written into this file.
 */
import { describe, expect, it } from "vitest"
import { findSecrets, redactSecrets } from "../secret-patterns"

const fill = (length: number, alphabet = "aB3dE6gH9") => Array.from({ length }, (_, i) => alphabet[i % alphabet.length]).join("")

const SAMPLES: Array<[kind: string, value: string]> = [
  ["OpenRouter", `sk-or-v1-${fill(64, "0123456789abcdef")}`],
  ["Anthropic", `sk-ant-api03-${fill(80)}-${fill(12)}AA`],
  ["API", `sk-${fill(48)}`],
  ["API", `sk-proj-${fill(60)}_${fill(40)}`],
  ["GitHub", `ghp_${fill(36)}`],
  ["GitHub", `github_pat_${fill(22)}_${fill(59)}`],
  ["AWS", "AKIA" + "Q7XM2RZ9TB4KD6WP"],
  ["Slack", `xoxb-${fill(12, "0123456789")}-${fill(12, "0123456789")}-${fill(24)}`],
  ["Slack", `xoxp-${fill(12, "0123456789")}-${fill(24)}`],
  ["JWT", `eyJ${fill(20)}.eyJ${fill(60)}.${fill(43)}`],
]

describe("key-shaped strings", () => {
  it.each(SAMPLES)("finds a %s key", (kind, value) => {
    const text = `вот ключ ${value} — используй его`
    const found = findSecrets(text)
    expect(found).toHaveLength(1)
    expect(found[0]!.kind).toBe(kind)
    expect(text.slice(found[0]!.start, found[0]!.end)).toBe(value)
  })

  it("finds a key at the start, the end, inside quotes and after an equals sign", () => {
    const key = SAMPLES[0]![1]
    for (const text of [key, `${key}\n`, `OPENROUTER_API_KEY=${key}`, `"${key}"`, `(${key})`]) {
      expect(findSecrets(text)).toHaveLength(1)
    }
  })

  it("reports each key once and in order", () => {
    const text = `${SAMPLES[4]![1]} и ${SAMPLES[0]![1]}`
    expect(findSecrets(text).map((match) => match.kind)).toEqual(["GitHub", "OpenRouter"])
  })

  it.each([
    "что за херня ? вместо справки",
    "используй модели кими для генерации, а не sk-модель",
    "task-runner, risk-assessment и ask-user-question-timeout остаются как есть",
    "sk-learn-pipeline-with-a-very-long-kebab-case-name-and-more-words",
    "коммит 6fe9eb8, полный хэш 96068fa3c1d2e4f5a6b7c8d9e0f1a2b3c4d5e6f7",
    "uuid 3f2504e0-4f89-11d3-9a0c-0305e82c3301 и путь /Users/me/Downloads/report.md",
    "eyJhbGciOiJIUzI1NiJ9 — это только заголовок, без подписи",
    "AKIA — префикс ключей AWS; AKIAIOSFODNN7 слишком короткий",
    "ghp_short и xoxb-123 не ключи",
    "https://example.com/a/b?c=d#sk-or-v1-docs",
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  ])("leaves ordinary text alone: %s", (text) => {
    expect(findSecrets(text)).toEqual([])
    expect(redactSecrets(text)).toBe(text)
  })

  it("redacts keys and keeps the rest of the line", () => {
    const line = `[provider] request failed for key ${SAMPLES[2]![1]} (401), token ${SAMPLES[9]![1]}`
    expect(redactSecrets(line)).toBe("[provider] request failed for key [API key] (401), token [JWT key]")
  })
})
