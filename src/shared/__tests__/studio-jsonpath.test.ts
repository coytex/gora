import { describe, expect, it } from "vitest"
import { firstJsonPath, JSONPATH_MAX_CHARS, JSONPATH_MAX_RESULTS, JSONPATH_MAX_SEGMENTS, parseJsonPath, queryJsonPath } from "../studio-jsonpath"

const doc = {
  id: "job1", status: "succeeded", n: 0, nested: { a: { b: "deep" } },
  data: [{ url: "https://x/1.png", kind: "image", ok: true }, { url: "https://x/2.mp4", kind: "video", ok: false }, { b64: "AAA", kind: "image", ok: true }],
  "odd key": [10, 20, 30], "it's": 1,
}

describe("JSONPath subset", () => {
  it("walks keys, nested keys, indexes (negative too) and wildcards", () => {
    expect(firstJsonPath(doc, "$.id")).toBe("job1")
    expect(firstJsonPath(doc, "$.nested.a.b")).toBe("deep")
    expect(firstJsonPath(doc, "$['odd key'][1]")).toBe(20)
    expect(firstJsonPath(doc, "$[\"odd key\"][-1]")).toBe(30)
    expect(queryJsonPath(doc, "$.data[*].kind")).toEqual(["image", "video", "image"])
    expect(queryJsonPath(doc, "$.data.*.url")).toEqual(["https://x/1.png", "https://x/2.mp4"])
    expect(firstJsonPath(doc, "$.n")).toBe(0)
    expect(firstJsonPath(doc, "$['it\\'s']")).toBe(1)
  })

  it("selects with a single comparison filter", () => {
    expect(queryJsonPath(doc, "$.data[?(@.kind == \"image\")].url")).toEqual(["https://x/1.png"])
    expect(queryJsonPath(doc, "$.data[?(@.kind != 'image')].url")).toEqual(["https://x/2.mp4"])
    expect(queryJsonPath(doc, "$.data[?(@.ok == true)]")).toHaveLength(2)
    expect(queryJsonPath(doc, "$.data[?(@.ok == false)].kind")).toEqual(["video"])
    // A literal may contain a closing bracket.
    expect(queryJsonPath({ list: [{ k: "a]b", v: 1 }] }, "$.list[?(@.k == \"a]b\")].v")).toEqual([1])
  })

  it("returns nothing, never throws, for a path that does not fit the data", () => {
    expect(queryJsonPath(doc, "$.missing.x")).toEqual([])
    expect(queryJsonPath(doc, "$.id[0]")).toEqual([])
    expect(queryJsonPath(doc, "$.data[9]")).toEqual([])
    expect(queryJsonPath(null, "$.a")).toEqual([])
    expect(queryJsonPath(doc, "not a path")).toEqual([])
  })

  it("refuses everything outside the subset", () => {
    for (const bad of ["", "id", "$..id", "$.a..b", "$.data[0:2]", "$.data[0,1]", "$.data[?(@.a > 1)]", "$.data[(@.length-1)]", "$.a()", "$.__proto__", "$['constructor']", "$.prototype.x",
      "$.data[?(@.__proto__ == 1)]", "$.", "$.a b", "$[", "$['a'", `$${".a".repeat(JSONPATH_MAX_SEGMENTS + 1)}`, `$.${"a".repeat(JSONPATH_MAX_CHARS)}`, "$.data[?(@.a == process.exit())]"]) {
      expect(parseJsonPath(bad).ok, bad).toBe(false)
    }
    expect(parseJsonPath(`$${".a".repeat(JSONPATH_MAX_SEGMENTS)}`).ok).toBe(true)
  })

  it("only reads own properties: the prototype chain is not reachable", () => {
    expect(queryJsonPath({}, "$.toString")).toEqual([])
    expect(queryJsonPath({ a: 1 }, "$.hasOwnProperty")).toEqual([])
    expect(queryJsonPath([], "$.length")).toEqual([])
    const polluted = JSON.parse("{\"__proto__\": {\"x\": 1}, \"y\": 2}")
    expect(queryJsonPath(polluted, "$.y")).toEqual([2])
  })

  it("caps the work and the result of a wide walk", () => {
    const wide = { a: Array.from({ length: 5000 }, (_, i) => ({ b: Array.from({ length: 10 }, () => i) })) }
    const found = queryJsonPath(wide, "$.a[*].b[*]")
    expect(found.length).toBeLessThanOrEqual(JSONPATH_MAX_RESULTS)
  })
})
