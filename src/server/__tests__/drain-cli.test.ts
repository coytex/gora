/**
 * `gora drain` and the `runtime:drain` agent scope: the CLI half of the deploy drain, against a fake session.
 * Plain vitest (no database).
 */
import { describe, expect, it } from "vitest"
// @ts-expect-error plain ESM module without types
import { main } from "../../../packages/gora-cli/src/main.mjs"
import { isProcedureAllowedForScopes } from "../../shared/agent-scopes"

const status = (patch: Record<string, unknown> = {}) => ({
  active: true, since: 1, expiresAt: 2, reason: null, idle: false, activeRuns: [{ id: "r1", status: "running", target: "project-task" }],
  tasks: [{ taskId: "t1", state: "saving" }], parked: [], openQuestions: 1, heldMessages: 0, ...patch,
})

function run(argv: string[], handlers: { query?: (path: string) => unknown; mutation?: (path: string, input: unknown) => unknown }) {
  const calls: Array<{ kind: string; path: string; input: unknown }> = []
  let stdout = ""
  let stderr = ""
  const connectImpl = async () => ({
    baseUrl: "http://127.0.0.1:1",
    client: {
      query: async (path: string, input?: unknown) => { calls.push({ kind: "query", path, input }); return handlers.query?.(path) },
      mutation: async (path: string, input?: unknown) => { calls.push({ kind: "mutation", path, input }); return handlers.mutation?.(path, input) },
    },
    close: async () => {},
  })
  const done = main([...argv, "--url", "http://127.0.0.1:1"], {
    out: (text: string) => { stdout += text }, err: (text: string) => { stderr += text },
    env: { GORA_TOKEN: "gat_test" }, connectImpl,
  })
  return done.then((code: number) => ({ code, calls, stdout, stderr }))
}

describe("gora drain", () => {
  it("start sends the reason and ttl and prints the state", async () => {
    const result = await run(["drain", "start", "--reason", "deploy", "--ttl", "900"], { mutation: () => status() })
    expect(result.code).toBe(0)
    expect(result.calls).toEqual([{ kind: "mutation", path: "projectOrchestrator.drainStart", input: { reason: "deploy", ttlSeconds: 900 } }])
    expect(result.stdout).toContain("drain on; 1 active run(s); saving 1/1")
  })

  it("start --wait polls until no run is active", async () => {
    const answers = [status(), status(), status({ idle: true, activeRuns: [] })]
    const result = await run(["drain", "start", "--wait", "--timeout", "30"], { mutation: () => status(), query: () => answers.shift() })
    expect(result.code).toBe(0)
    expect(result.calls.filter((call: { path: string }) => call.path === "projectOrchestrator.drainStatus")).toHaveLength(3)
    expect(result.stdout).toContain("idle")
  })

  it("end reports how many tasks continue", async () => {
    const result = await run(["drain", "end"], { mutation: () => ({ ended: true, resumed: 2, status: status({ active: false }) }) })
    expect(result.code).toBe(0)
    expect(result.stdout).toContain("2 task(s) continue")
  })

  it("an unknown subcommand is a usage error", async () => {
    const result = await run(["drain", "nope"], {})
    expect(result.code).toBe(2)
  })
})

describe("runtime:drain scope", () => {
  it("grants the three drain procedures and nothing else", () => {
    const scopes = ["runtime:drain"]
    for (const path of ["projectOrchestrator.drainStart", "projectOrchestrator.drainEnd", "projectOrchestrator.drainStatus"]) {
      expect(isProcedureAllowedForScopes(path, scopes)).toBe(true)
    }
    expect(isProcedureAllowedForScopes("projectOrchestrator.cancelTask", scopes)).toBe(false)
    expect(isProcedureAllowedForScopes("runs.start", scopes)).toBe(false)
  })

  it("the default scopes cannot drain the server", () => {
    expect(isProcedureAllowedForScopes("projectOrchestrator.drainStart", ["runs:start", "runs:read", "tasks:read"])).toBe(false)
  })
})
