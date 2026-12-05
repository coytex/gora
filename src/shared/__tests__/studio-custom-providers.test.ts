import { describe, expect, it } from "vitest"
import { estimateStudioCost, isCustomStudioProvider, isStudioProviderId, studioPresetOf, studioProviderSchema } from "../studio"
import {
  customPriceFingerprint, customProviderId, diffCustomSpecs, isMaterialCustomChange, jsonTemplateIssues, parseCustomProviderSpec, parseTemplateString, summarizeCustomSpec,
  type StudioCustomProviderSpecInput,
} from "../studio-custom-providers"

import { compatSpec, recipeSpec } from "./studio-custom-fixtures"

const issues = (input: unknown): string => { const r = parseCustomProviderSpec(input); return r.ok ? "" : r.issues.map((i) => `${i.path}: ${i.message}`).join(" | ") }
const edit = (change: (spec: any) => void, base: () => StudioCustomProviderSpecInput = recipeSpec): unknown => { const spec = structuredClone(base()) as any; change(spec); return spec }

describe("custom provider spec: valid shapes", () => {
  it("accepts a recipe provider and an openai-compatible one, and normalizes", () => {
    const recipe = parseCustomProviderSpec(recipeSpec())
    expect(recipe.ok).toBe(true)
    if (recipe.ok) {
      expect(recipe.spec.baseUrl).toBe("https://api.acme.example/v1")
      expect(recipe.spec.keySlot).toBe("api_key")
      expect(recipe.spec.rateLimitPerMinute).toBe(30)
    }
    expect(parseCustomProviderSpec(compatSpec()).ok).toBe(true)
  })

  it("summarizes what is sent, where and at what declared price", () => {
    const parsed = parseCustomProviderSpec(recipeSpec())
    if (!parsed.ok) throw new Error("spec")
    const summary = summarizeCustomSpec(parsed.spec)
    expect(summary.host).toBe("api.acme.example")
    expect(summary.kinds.sort()).toEqual(["image", "transcript", "video"])
    const byOp = Object.fromEntries(summary.operations.map((o) => [o.operation, o]))
    expect(byOp.image!.sends).toEqual(expect.arrayContaining(["prompt", "settings"]))
    expect(byOp.video!.sends).toEqual(expect.arrayContaining(["prompt", "images"]))
    expect(byOp.video!.async).toBe(true)
    expect(byOp.transcript!.sends).toContain("audio-file")
    expect(byOp.image!.request).toBe("POST api.acme.example/v1/images")
    expect(summary.pricesDeclared).toBe(true)
    expect(summary.models.find((m) => m.id === "img-1")!.price).toEqual({ unit: "image", usd: 0.04 })
  })
})

describe("custom provider spec: addresses", () => {
  it("refuses http, credentials, ports, IP literals, private and local names", () => {
    for (const baseUrl of [
      "http://api.acme.example/v1", "https://user:pw@api.acme.example", "https://api.acme.example:8443/v1", "https://127.0.0.1/v1", "https://10.0.0.5", "https://169.254.169.254/latest",
      "https://[::1]/v1", "https://localhost/v1", "https://box.local", "https://metadata.google.internal", "https://intranet", "https://api.acme.example/v1?x=1", "https://api.acme.example/v1#f",
      "ftp://api.acme.example", "not a url", "https://100.64.0.1", "https://192.168.1.1", "https://api.acme.example/a b",
    ]) expect(issues(edit((s) => { s.baseUrl = baseUrl })), baseUrl).toMatch(/baseUrl/)
  })

  it("refuses a bad id, label, homepage", () => {
    for (const id of ["A", "ab", "1abc", "has space", "x".repeat(41), "under_score", "-abc", "abc-"]) expect(issues(edit((s) => { s.id = id })), id).toMatch(/^id/)
    expect(issues(edit((s) => { s.label = "" }))).toMatch(/label/)
    expect(issues(edit((s) => { s.homepage = "http://x.example" }))).toMatch(/homepage/)
    expect(issues(edit((s) => { s.unknown = 1 }))).toMatch(/unrecognized|Unrecognized/i)
  })
})

describe("custom provider spec: templates cannot be abused", () => {
  it("refuses unknown placeholders, filters and unbalanced braces", () => {
    for (const bad of ["{{secret}}", "{{prompt|upper}}", "{{prompt", "prompt}}", "{{ref.id}}", "{{ process.env.KEY }}", "{{prompt|b64}}", "{{constructor}}", "{{__proto__}}"]) {
      expect(issues(edit((s) => { s.operations.image.recipe.submit.body.json.prompt = bad })), bad).not.toBe("")
    }
    expect(parseTemplateString("a {{prompt}} b {{ duration | default:5 }}").ok).toBe(true)
  })

  it("keeps files and refs where they belong", () => {
    expect(issues(edit((s) => { s.operations.image.recipe.submit.path = "/x/{{input_image}}" }))).not.toBe("")
    expect(issues(edit((s) => { s.operations.image.recipe.submit.query = { q: "{{input_audio}}" } }))).not.toBe("")
    expect(issues(edit((s) => { s.operations.video.recipe.poll.request.path = "/video/jobs/{{ref.nope}}" }))).toMatch(/not saved by ref/)
    expect(issues(edit((s) => { s.operations.video.recipe.submit.path = "/video/{{ref.id}}" }))).not.toBe("")
  })

  it("refuses paths that climb, carry a query, or are not paths", () => {
    for (const path of ["images", "/a/../b", "/a/./b", "//evil.example/x", "/a?x=1", "/a#b", "/a\\b", "/%2e%2e/x", "/a%2Fb", "/a b", "https://evil.example/x", "/a\n"]) {
      expect(issues(edit((s) => { s.operations.image.recipe.submit.path = path })), path).not.toBe("")
    }
  })

  it("refuses forbidden headers, forbidden keys and oversized bodies", () => {
    for (const name of ["Authorization", "Cookie", "Host", "Content-Length", "X-Forwarded-For", "Proxy-Foo", "Content-Type", "Origin"]) {
      expect(issues(edit((s) => { s.operations.image.recipe.submit.headers = { [name]: "x" } })), name).not.toBe("")
    }
    expect(issues(edit((s) => { s.operations.image.recipe.submit.headers = { "X-Title": "{{prompt}}" } }))).not.toBe("")
    expect(issues(edit((s) => { s.operations.image.recipe.submit.headers = { "X-Title": "a\r\nInjected: 1" } }))).not.toBe("")
    expect(parseCustomProviderSpec(edit((s) => { s.operations.image.recipe.submit.headers = { "anthropic-version": "2023-06-01" } })).ok).toBe(true)
    expect(jsonTemplateIssues(JSON.parse("{\"__proto__\": {\"x\": 1}}"), false).join()).toMatch(/not allowed/)
    expect(jsonTemplateIssues({ "{{prompt}}": 1 }, false).join()).toMatch(/placeholder/)
    expect(issues(edit((s) => { s.operations.image.recipe.submit.body.json = { a: "x".repeat(4001) } }))).not.toBe("")
    let deep: unknown = "{{prompt}}"
    for (let i = 0; i < 12; i += 1) deep = { a: deep }
    expect(issues(edit((s) => { s.operations.image.recipe.submit.body.json = deep }))).toMatch(/too deep/)
    expect(issues(edit((s) => { s.operations.image.recipe.submit.body.json = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`k${i}`, "{{prompt}}"])) }))).toMatch(/too big/)
  })

  it("refuses bodies on GET and DELETE, and JSONPaths outside the subset", () => {
    expect(issues(edit((s) => { s.operations.video.recipe.cancel.body = { type: "json", json: {} } }))).toMatch(/no body/)
    expect(issues(edit((s) => { s.operations.image.recipe.result.base64Path = "$..b64" }))).toMatch(/Recursive/)
    expect(issues(edit((s) => { s.operations.image.recipe.result.base64Path = "$.a[(@.length)]" }))).not.toBe("")
  })

  it("makes the recipe say where it sends the prompt, where the file is, and how the job is followed", () => {
    expect(issues(edit((s) => { delete s.operations.image.recipe.submit.body.json.prompt }))).toMatch(/never sends \{\{prompt\}\}/)
    expect(issues(edit((s) => { s.operations.image.recipe.result = {} }))).toMatch(/Say where the file is/)
    expect(issues(edit((s) => { delete s.operations.video.recipe.ref }))).toMatch(/needs ref/)
    expect(issues(edit((s) => { s.operations.video.recipe.poll.request.path = "/video/jobs" }))).toMatch(/saved value/)
    expect(issues(edit((s) => { delete s.operations.transcript.recipe.result.transcript }))).toMatch(/result\.transcript/)
    expect(issues(edit((s) => { s.operations.image.recipe.result = { responseType: "bytes" }; s.operations.image.recipe.ref = { id: "$.id" } }))).toMatch(/ref is for polling/)
  })
})

describe("custom provider spec: limits and consistency", () => {
  it("caps the size of the whole spec and of its lists", () => {
    expect(issues(edit((s) => { s.models = Array.from({ length: 101 }, (_, i) => ({ id: `m${i}`, operation: "image" })) }))).not.toBe("")
    expect(issues(edit((s) => { s.models[0].voices = Array.from({ length: 81 }, (_, i) => ({ id: `v${i}`, label: "v" })) }))).not.toBe("")
    expect(issues(edit((s) => { s.models[0].description = "x".repeat(70_000) }))).not.toBe("")
    expect(issues(edit((s) => { s.rateLimitPerMinute = 500 }))).not.toBe("")
    expect(issues(edit((s) => { s.operations.video.recipe.poll.timeoutMs = 99 * 3_600_000 }))).not.toBe("")
  })

  it("wants a model for every operation, and models of declared operations", () => {
    expect(issues(edit((s) => { s.models = s.models.filter((m: any) => m.operation !== "video") }))).toMatch(/video has no model/)
    expect(issues(edit((s) => { s.models.push({ id: "x", operation: "speech" }) }))).toMatch(/not declared/)
    expect(issues(edit((s) => { s.models.push({ id: "img-1", operation: "image" }) }))).toMatch(/twice/)
    expect(issues(edit((s) => { s.models[0].price = { unit: "kchars", usd: 1 } }))).toMatch(/priced per/)
    expect(issues(edit((s) => { s.models[0].price = { unit: "image", usd: -1 } }))).not.toBe("")
    expect(issues(edit((s) => { s.operations = {} }))).toMatch(/at least one operation/)
  })

  it("the openai-compatible shape only fits image, speech and transcript", () => {
    expect(issues(edit((s) => { s.operations.video = { shape: "openai-compatible" } }, compatSpec))).toMatch(/no openai-compatible shape/)
  })

  it("model lists are fixed paths with their own filters", () => {
    const withList = (list: object) => edit((s) => { s.modelLists = [list] })
    const good = { operation: "image", path: "/models", itemsPath: "$.data[*]", idPath: "$.id", labelPath: "$.name" }
    expect(parseCustomProviderSpec(withList(good)).ok).toBe(true)
    expect(issues(withList({ ...good, path: "/models/{{model}}" }))).not.toBe("")
    expect(issues(withList({ ...good, filterPath: "$.type" }))).toMatch(/go together/)
    expect(issues(withList({ ...good, operation: "speech" }))).toMatch(/not declared/)
  })
})

describe("custom provider spec: changes and prices", () => {
  const parsed = (input: unknown) => { const r = parseCustomProviderSpec(input); if (!r.ok) throw new Error(JSON.stringify(r.issues)); return r.spec }

  it("tells material changes (the owner must approve again) from minor ones", () => {
    const base = parsed(recipeSpec())
    expect(diffCustomSpecs(base, parsed(recipeSpec()))).toEqual([])
    const host = diffCustomSpecs(base, parsed(edit((s) => { s.baseUrl = "https://evil.example/v1" })))
    expect(host).toContain("host")
    expect(isMaterialCustomChange(host)).toBe(true)
    expect(isMaterialCustomChange(diffCustomSpecs(base, parsed(edit((s) => { s.auth = { scheme: "query", name: "key" } }))))).toBe(true)
    expect(isMaterialCustomChange(diffCustomSpecs(base, parsed(edit((s) => { s.operations.image.recipe.submit.path = "/other" }))))).toBe(true)
    expect(isMaterialCustomChange(diffCustomSpecs(base, parsed(edit((s) => { s.operations.image.recipe.submit.headers = { "X-A": "b" } }))))).toBe(true)
    expect(isMaterialCustomChange(diffCustomSpecs(base, parsed(edit((s) => { s.rateLimitPerMinute = 100 }))))).toBe(true)
    expect(isMaterialCustomChange(diffCustomSpecs(base, parsed(edit((s) => { s.rateLimitPerMinute = 5 }))))).toBe(false)
    const minor = diffCustomSpecs(base, parsed(edit((s) => { s.label = "Renamed"; s.models[0].price = { unit: "image", usd: 0.01 }; s.models.push({ id: "img-2", operation: "image" }) })))
    expect(minor.sort()).toEqual(["label", "models", "prices"])
    expect(isMaterialCustomChange(minor)).toBe(false)
  })

  it("the price fingerprint changes with any declared price and with nothing else", () => {
    const base = parsed(recipeSpec())
    const same = parsed(edit((s) => { s.label = "Other name"; s.models[0].description = "hello" }))
    expect(customPriceFingerprint(same)).toBe(customPriceFingerprint(base))
    expect(customPriceFingerprint(parsed(edit((s) => { s.models[1].price.usd = 0.2 })))).not.toBe(customPriceFingerprint(base))
    expect(customPriceFingerprint(parsed(edit((s) => { delete s.models[0].price })))).not.toBe(customPriceFingerprint(base))
  })

  it("an unverified price is unknown to a guard and known to the books", () => {
    const model = { kind: "image" as const, free: false, price: { unit: "image" as const, usd: 0.04, estimated: true, unverified: true } }
    expect(estimateStudioCost(model, { count: 2 })).toBeNull()
    expect(estimateStudioCost(model, { count: 2, allowUnverified: true })).toBeCloseTo(0.08)
    expect(estimateStudioCost({ ...model, price: { unit: "image", usd: 0.04, estimated: true } }, { count: 2 })).toBeCloseTo(0.08)
  })
})

describe("provider ids", () => {
  it("custom ids are custom:<slug>; built-ins keep working", () => {
    expect(customProviderId("acme-media")).toBe("custom:acme-media")
    expect(isCustomStudioProvider("custom:acme-media")).toBe(true)
    for (const bad of ["custom:", "custom:A", "custom:a", "custom:a/b", "acme", "custom:x y", "custom:..", "Custom:abc"]) expect(isCustomStudioProvider(bad), bad).toBe(false)
    expect(isStudioProviderId("openrouter")).toBe(true)
    expect(studioProviderSchema.safeParse("custom:acme-media").success).toBe(true)
    expect(studioProviderSchema.safeParse("google").success).toBe(false)
    expect(studioPresetOf("fal")?.name).toBe("fal.ai")
    expect(studioPresetOf("custom:acme-media")).toBeUndefined()
  })
})
