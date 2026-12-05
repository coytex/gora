import { afterEach, describe, expect, it } from "vitest"
import { figmaFixtureFile } from "../../../../shared/design-canvas/__tests__/fixtures/figma-fixtures"
import { FigmaRestClient, FigmaRestError } from "../figma-rest"
import { startFakeFigma, type FakeFigma } from "./fake-figma"

const TOKEN = "figd_TESTTOKEN0123456789abcdef"
let fake: FakeFigma | null = null
afterEach(async () => { await fake?.close(); fake = null })
const sleeps: number[] = []
const sleep = async (ms: number) => { sleeps.push(ms) }

describe("figma REST client against a fake Figma", () => {
  it("reads the outline, then the frames in chunks, and rebuilds one file", async () => {
    fake = await startFakeFigma({ file: figmaFixtureFile(), token: TOKEN })
    const progress: string[] = []
    const c = new FigmaRestClient({ token: TOKEN, baseUrl: fake.base, sleep, chunk: 2, onProgress: (p) => progress.push(`${p.phase}:${p.done}/${p.total}`) })
    const outline = await c.outline("FIXTUREKEY00")
    expect(outline.pages.map((p) => p.name)).toEqual(["Экраны", "Компоненты"])
    expect(outline.pages[0]!.frames.map((f) => f.id)).toEqual(["1:1", "2:1", "3:1", "4:1", "5:1"])
    expect(outline.pages[0]!.frames.find((f) => f.id === "1:1")!.dev).toMatch(/^(m|t|web)\d+$/)
    const file = (await c.getFile({ fileKey: "FIXTUREKEY00", nodeIds: [] })) as any
    expect(file.document.children[0].children.map((n: any) => n.id)).toEqual(["1:1", "2:1", "3:1", "4:1", "5:1"])
    expect(file.document.children[0].children[0].children.length).toBeGreaterThan(0) // full frames, not the outline
    expect(file.components["5:11"]).toBeTruthy()
    const nodeCalls = fake.requests.filter((r) => r.path.endsWith("/nodes"))
    expect(nodeCalls.length).toBe(3) // 5 screens and 1 component set, 2 per request
    expect(progress.at(-1)).toMatch(/^frames:6\/6$/)
  })

  it("a chosen set of frames reads only those", async () => {
    fake = await startFakeFigma({ file: figmaFixtureFile() })
    const c = new FigmaRestClient({ token: TOKEN, baseUrl: fake.base, sleep })
    const file = (await c.getFile({ fileKey: "FIXTUREKEY00", nodeIds: ["2:1"] })) as any
    expect(file.document.children.flatMap((p: any) => p.children.map((n: any) => n.id))).toEqual(["2:1"])
  })

  it("backs off on 429 (Retry-After) and succeeds", async () => {
    sleeps.length = 0
    fake = await startFakeFigma({ file: figmaFixtureFile(), rateLimit: 2 })
    const c = new FigmaRestClient({ token: TOKEN, baseUrl: fake.base, sleep })
    expect((await c.me()).handle).toBe("owner")
    expect(sleeps).toEqual([1000, 1000])
  })

  it("gives up after the retries and says so without the token", async () => {
    fake = await startFakeFigma({ file: figmaFixtureFile(), rateLimit: 99 })
    const c = new FigmaRestClient({ token: TOKEN, baseUrl: fake.base, sleep, maxRetries: 2 })
    const err = await c.me().catch((e) => e)
    expect(err).toBeInstanceOf(FigmaRestError)
    expect(err.code).toBe("ratelimit")
    expect(String(err.message)).not.toContain(TOKEN)
  })

  it("413 halves the chunk until the request fits", async () => {
    fake = await startFakeFigma({ file: figmaFixtureFile(), maxIds: 1 })
    const c = new FigmaRestClient({ token: TOKEN, baseUrl: fake.base, sleep, chunk: 8 })
    const file = (await c.getFile({ fileKey: "FIXTUREKEY00", nodeIds: [] })) as any
    expect(file.document.children[0].children).toHaveLength(5)
    const sizes = fake.requests.filter((r) => r.path.endsWith("/nodes")).map((r) => new URL(`http://x${r.query}`).searchParams.get("ids")!.split(",").length)
    expect(sizes[0]).toBe(6)
    expect(sizes.at(-1)).toBe(1)
  })

  it("the token goes in the header only: never in a URL, and not to the image host path", async () => {
    fake = await startFakeFigma({ file: figmaFixtureFile(), token: TOKEN, images: { IMGWIDE: new Uint8Array([1, 2, 3]) }, renders: { "1:1": new Uint8Array([9]) } })
    const c = new FigmaRestClient({ token: TOKEN, baseUrl: fake.base, sleep })
    await c.me(); await c.getImageFills("FIXTUREKEY00"); await c.getRenders("FIXTUREKEY00", ["1:1", "2:1"], 1)
    const urls = await c.getImageFills("FIXTUREKEY00")
    expect((await c.download(urls.IMGWIDE!))?.bytes).toEqual(new Uint8Array([1, 2, 3]))
    for (const r of fake.requests) expect(r.path + r.query).not.toContain(TOKEN)
    expect(fake.requests.filter((r) => r.path.startsWith("/v1/")).every((r) => r.token === TOKEN)).toBe(true)
    expect(fake.requests.filter((r) => r.path.startsWith("/img/") || r.path.startsWith("/render/")).every((r) => r.token === null)).toBe(true)
    expect(await c.getRenders("FIXTUREKEY00", ["1:1", "2:1"], 1)).toMatchObject({ "2:1": null })
  })

  it("variables: null on a plan that does not give them; a wrong token is auth", async () => {
    fake = await startFakeFigma({ file: figmaFixtureFile(), token: TOKEN })
    expect(await new FigmaRestClient({ token: TOKEN, baseUrl: fake.base, sleep }).getVariables("FIXTUREKEY00")).toBeNull()
    const bad = await new FigmaRestClient({ token: "figd_WRONGTOKEN000000000000000", baseUrl: fake.base, sleep }).me().catch((e) => e)
    expect(bad.code).toBe("forbidden")
    const nf = await new FigmaRestClient({ token: TOKEN, baseUrl: fake.base, sleep }).outline("NOSUCHFILE00").catch((e) => e)
    expect(nf.code).toBe("notfound")
  })

  it("the token is only ever sent to api.figma.com (or a loopback test server)", () => {
    expect(() => new FigmaRestClient({ token: TOKEN, baseUrl: "https://evil.example.com" })).toThrow(/only sent to api.figma.com/)
    expect(() => new FigmaRestClient({ token: TOKEN, baseUrl: "http://figma.com.evil.test" })).toThrow()
    expect(() => new FigmaRestClient({ token: TOKEN, baseUrl: "https://api.figma.com" })).not.toThrow()
    expect(() => new FigmaRestClient({ token: "" })).toThrow()
  })

  it("a download refuses a plain http host and too big a body", async () => {
    fake = await startFakeFigma({ file: figmaFixtureFile(), images: { A: new Uint8Array(100) } })
    const c = new FigmaRestClient({ token: TOKEN, baseUrl: fake.base, sleep })
    expect(await c.download("http://example.com/x.png")).toBeNull()
    expect(await c.download(`${fake.base}/img/A`, 50)).toBeNull()
    expect((await c.download(`${fake.base}/img/A`))?.bytes.length).toBe(100)
  })
})
