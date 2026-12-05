/**
 * ONE brand per project through the `design` tool: no propose_brand, `set_brand` with `replace:true` archives the brand it replaces
 * (the last five stay), an edit without it merges and archives nothing, and both transports behave the same.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { DESIGN_ACTIONS, DESIGN_LIMITS, DESIGN_ROLE_ACTIONS, DESIGN_SHORT_ACTIONS } from "../../../../shared/design"
import { stageStates } from "../approval"
import { archiveBrand, historySlug } from "../direction"
import { approveStage } from "../approval"
import { loadApprovals } from "../profile-store"
import { readDesignModel, writeDesignFile } from "../store"
import { designAcpTools } from "../tool-registration"
import { designToolShape, DESIGN_TOOL_DESCRIPTION } from "../tool-definitions"
import { runDesignTool } from "../tool-run"
import { canon, CHAT, cleanupRoots, completeBrandFixture, historyFixture, identityFixture, rationaleFixture, tempRoot, toolDeps } from "./helpers"

cleanupRoots()
type R = Record<string, any>
const ctx = { chatId: CHAT }
const orch = (root: string, now = 1_000_000) => { const deps = toolDeps(root, { now: () => now }); return { deps, run: (args: Record<string, unknown>) => runDesignTool(args, ctx, "orchestrator", deps) as Promise<R> } }
const { key: _key, ...completeData } = completeBrandFixture()
void _key
/** A different, complete brand: another accent hue, another fonts pair, its own rationale. */
const another = (n: number) => ({
  ...completeData,
  essence: `FIXTURE brand number ${n}`,
  summary: `FIXTURE: brand number ${n}.`,
  ...({ palette: identityFixture(`oklch(0.55 0.1 ${60 + n * 10})`).palette }),
  rationale: { ...rationaleFixture(), why: `FIXTURE ONLY, brand ${n}: the widget catalogue tool is read all day, so this one is quiet and exact.` },
})
const historyDir = (root: string) => join(root, ".gora/design/brand.options")
const names = (root: string) => (existsSync(historyDir(root)) ? readdirSync(historyDir(root)).sort() : [])

describe("the design tool has no propose_brand", () => {
  it("is in no action list, no role and no short set; the input has no options and does have replace", () => {
    expect(DESIGN_ACTIONS).not.toContain("propose_brand")
    for (const list of [...Object.values(DESIGN_ROLE_ACTIONS), DESIGN_SHORT_ACTIONS]) expect(list).not.toContain("propose_brand")
    expect(Object.keys(designToolShape)).not.toContain("options")
    expect(Object.keys(designToolShape)).toContain("replace")
    expect(DESIGN_TOOL_DESCRIPTION).not.toMatch(/propose_brand|up to 3/)
    expect(DESIGN_TOOL_DESCRIPTION).toMatch(/ONE brand/)
  })

  it("answers a call to it, on either transport, with the schema's refusal and writes nothing", async () => {
    const root = tempRoot()
    const { run, deps } = orch(root)
    const viaTool = await run({ action: "propose_brand", options: [{ slug: "a" }] })
    expect(viaTool.ok).toBe(false)
    expect(viaTool.error).toMatch(/action/)
    const acp = designAcpTools(ctx, "orchestrator", deps) as Record<string, { execute: (a: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }> }>
    const viaAcp = await acp.design!.execute({ action: "propose_brand", options: [{ slug: "a" }] })
    expect(viaAcp.isError).toBe(true)
    expect(JSON.parse(viaAcp.content[0]!.text)).toEqual(viaTool)
    expect(names(root)).toEqual([])
  })

  it("keeps set_brand to the orchestrator: a task agent is refused", async () => {
    const root = tempRoot()
    const deps = toolDeps(root, { projectPath: "/project-main" })
    const r = await runDesignTool({ action: "set_brand", data: completeData, replace: true }, ctx, "task", deps) as R
    expect(r.error).toMatch(/not available to a task agent/)
    expect(existsSync(join(root, ".gora/design/brand.json"))).toBe(false)
  })
})

describe("set_brand with replace", () => {
  it("writes the first brand with nothing to archive", async () => {
    const root = tempRoot()
    const r = await orch(root).run({ action: "set_brand", data: completeData, replace: true })
    expect(r).toMatchObject({ ok: true, created: true })
    expect(r.archived).toBeUndefined()
    expect(names(root)).toEqual([])
  })

  it("archives the brand it replaces, as it was, and writes the new one whole (nothing is merged from the old)", async () => {
    const root = tempRoot()
    await orch(root, 1_000_000).run({ action: "set_brand", data: completeData })
    const { fonts: _f, mono: _m, ...withoutFonts } = another(1) as R
    void _f, void _m
    const r = await orch(root, 2_000_000).run({ action: "set_brand", data: withoutFonts, replace: true })
    const slug = historySlug(2_000_000)
    expect(r).toMatchObject({ ok: true, archived: `brand-option:${slug}` })
    expect(names(root)).toEqual([`${slug}.json`])
    const archived = JSON.parse(readFileSync(join(historyDir(root), `${slug}.json`), "utf8"))
    expect(archived).toMatchObject({ key: `brand-option:${slug}`, archivedAt: 2_000_000, essence: completeData.essence, fonts: { display: "Fixture Display" } })
    const loaded = await readDesignModel(root)
    expect(loaded.brand?.essence).toBe("FIXTURE brand number 1")
    expect(loaded.brand?.fonts).toBeUndefined() // not merged from the old brand
    expect(loaded.gaps).toEqual([])
    expect(loaded.brandOptions.map((o) => o.key)).toEqual([`brand-option:${slug}`])
  })

  it("without replace an edit merges the fields given and archives nothing", async () => {
    const root = tempRoot()
    const t = orch(root)
    await t.run({ action: "set_brand", data: completeData })
    const r = await t.run({ action: "set_brand", data: { mood: "FIXTURE edited mood" } })
    expect(r).toMatchObject({ ok: true, changed: true })
    expect(r.archived).toBeUndefined()
    expect(names(root)).toEqual([])
    const brand = (await readDesignModel(root)).brand!
    expect(brand.mood).toBe("FIXTURE edited mood")
    expect(brand.fonts?.display).toBe("Fixture Display")
    expect(brand.rationale?.basedOn).toBe("new")
  })

  it("archives nothing when the new brand is the one that is there", async () => {
    const root = tempRoot()
    const t = orch(root)
    await t.run({ action: "set_brand", data: completeData })
    const r = await t.run({ action: "set_brand", data: completeData, replace: true })
    expect(r).toMatchObject({ ok: true, changed: false })
    expect(r.archived).toBeUndefined()
    expect(names(root)).toEqual([])
  })

  it("loses nothing when the new brand is refused: no entry is archived and the old brand stays", async () => {
    const root = tempRoot()
    const t = orch(root)
    await t.run({ action: "set_brand", data: completeData })
    const before = readFileSync(join(root, ".gora/design/brand.json"), "utf8")
    const bad = await t.run({ action: "set_brand", data: { ...another(1), palette: { ...identityFixture().palette, accent: "#00897b" } }, replace: true })
    expect(bad.ok).toBe(false)
    expect(bad.error).toMatch(/OKLch/)
    expect(await t.run({ action: "set_brand", replace: true, manifest: { apps: [] } })).toMatchObject({ ok: false })
    expect(await t.run({ action: "set_brand", data: { ...another(1), key: "component:x" }, replace: true })).toMatchObject({ ok: false })
    expect(names(root)).toEqual([])
    expect(readFileSync(join(root, ".gora/design/brand.json"), "utf8")).toBe(before)
  })

  it("takes the owner's approval of the old brand back, and the history never counts in the approval", async () => {
    const root = tempRoot()
    const { run, deps } = orch(root)
    await run({ action: "set_brand", data: completeData })
    approveStage("p1", "brand", await readDesignModel(root), 5, deps.sqlite)
    expect(stageStates(await readDesignModel(root), loadApprovals("p1", deps.sqlite)).brand.status).toBe("approved")
    const r = await run({ action: "set_brand", data: another(1), replace: true })
    expect(r.approvalReset).toEqual(["brand"])
    expect(r.warning).toMatch(/proposed again/)
    expect(stageStates(await readDesignModel(root), loadApprovals("p1", deps.sqlite)).brand.status).toBe("proposed")
  })

  it("keeps two replacements in the same second apart", async () => {
    const root = tempRoot()
    const t = orch(root, 3_000_000)
    await t.run({ action: "set_brand", data: completeData })
    await t.run({ action: "set_brand", data: another(1), replace: true })
    await t.run({ action: "set_brand", data: another(2), replace: true })
    const slug = historySlug(3_000_000)
    expect(names(root)).toEqual([`${slug}-2.json`, `${slug}.json`])
  })
})

describe("the history keeps the last five", () => {
  it("evicts the oldest when a sixth is archived, and says which", async () => {
    const root = tempRoot()
    await orch(root, 1_000_000).run({ action: "set_brand", data: completeData })
    let last: R = {}
    for (let n = 1; n <= 7; n++) last = await orch(root, 1_000_000 + n * 86_400_000).run({ action: "set_brand", data: another(n), replace: true })
    // seven replacements archived seven brands; five stay, the two oldest are gone
    expect(names(root)).toHaveLength(DESIGN_LIMITS.brandHistory)
    const loaded = await readDesignModel(root)
    expect(loaded.gaps).toEqual([])
    const kept = loaded.brandOptions.map((o) => o.archivedAt!).sort((a, b) => a - b)
    expect(kept).toEqual([3, 4, 5, 6, 7].map((n) => 1_000_000 + n * 86_400_000))
    expect(last.evicted).toEqual([`brand-option:${historySlug(1_000_000 + 2 * 86_400_000)}`])
    // the brand that is on file is the seventh
    expect(loaded.brand?.essence).toBe("FIXTURE brand number 7")
  })

  it("treats files of the earlier format (no date) and unreadable ones as the oldest", async () => {
    const root = tempRoot()
    for (const slug of ["calm", "bold"]) await writeDesignFile(root, `brand.options/${slug}.json`, canon("brandOption", { ...historyFixture(slug), archivedAt: undefined, title: `Old ${slug}`, rationale: "one line" }))
    await writeDesignFile(root, "brand.options/20261101-000000.json", canon("brandOption", historyFixture("20261101-000000", 500)))
    writeFileSync(join(historyDir(root), "broken.json"), "{ not json")
    await writeDesignFile(root, "brand.json", canon("brand", completeBrandFixture()))
    expect(names(root)).toHaveLength(4)
    const r = await orch(root, 9_000_000).run({ action: "set_brand", data: another(1), replace: true })
    expect(r.ok).toBe(true)
    expect(names(root)).toHaveLength(5)
    // room for one more: nothing evicted yet; the next replacement pushes out the oldest of the old files
    const r2 = await orch(root, 9_500_000).run({ action: "set_brand", data: another(2), replace: true })
    expect(r2.evicted).toHaveLength(1)
    expect(names(root)).toHaveLength(5)
    const r3 = await orch(root, 9_900_000).run({ action: "set_brand", data: another(3), replace: true })
    expect(r3.evicted).toHaveLength(1)
    const remaining = names(root)
    expect(remaining).toHaveLength(5)
    // the two dateless files and the unreadable one went before the dated ones
    expect(remaining.filter((n) => ["bold.json", "calm.json", "broken.json"].includes(n))).toHaveLength(1)
    expect(remaining).toContain(`${historySlug(9_000_000)}.json`)
  })

  it("archiveBrand does nothing without a brand", async () => {
    const root = tempRoot()
    expect(await archiveBrand(root, await readDesignModel(root), 1)).toBeNull()
  })

  it("lists the history through get, newest first, with the rationale, and does not offer it as options", async () => {
    const root = tempRoot()
    await orch(root, 1_000_000).run({ action: "set_brand", data: completeData })
    await orch(root, 2_000_000).run({ action: "set_brand", data: another(1), replace: true })
    await orch(root, 3_000_000).run({ action: "set_brand", data: another(2), replace: true })
    const got = await orch(root).run({ action: "get", filter: { kind: "brand-history" } })
    expect(got.data.brandOptions).toBeUndefined()
    expect(got.data.brandHistory.map((h: R) => h.archivedAt)).toEqual([3_000_000, 2_000_000])
    expect(got.data.brandHistory[0]).toMatchObject({ summary: "FIXTURE: brand number 1.", rationale: { basedOn: "new" } })
    const bad = await orch(root).run({ action: "get", filter: { kind: "brand-options" } })
    expect(bad.ok).toBe(false)
    // the plain get names the current brand with its rationale
    const plain = await orch(root).run({ action: "get" })
    expect(plain.data.brand.rationale.projectDetail).toMatch(/seventeen/)
  })
})
