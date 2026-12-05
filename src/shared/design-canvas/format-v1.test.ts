import { describe, expect, it } from "vitest"
import { CANVAS_LIMITS, parseFrame, serializeFrame, validateFrame } from "./format-v1"
import { sampleFrames, sampleFrameTexts } from "./__tests__/sample-frames"

const H = '{"v":1,"screen":"screen:web/orders.list","dev":"m390","w":390,"h":844,"title":"Каталог","x":0,"y":0}'

describe("parseFrame", () => {
  it("reads the header and the elements in line order", () => {
    const r = parseFrame([H, '{"id":"a","t":"text","x":24,"y":56,"w":342,"text":"Каталог","size":28,"weight":700}', '{"id":"b","t":"rect","x":16,"y":120,"w":358,"h":96,"fill":"$surface","r":12}'].join("\n"))
    expect(r.ok).toBe(true)
    expect(r.frame!.meta).toMatchObject({ screen: "screen:web/orders.list", dev: "m390", w: 390, h: 844, title: "Каталог", bg: "$bg", x: 0, y: 0 })
    expect(r.frame!.elements.map((e) => e.id)).toEqual(["a", "b"])
  })

  it("reports every problem of every line at once, not the first", () => {
    const text = [
      H,
      '{"id":"a","t":"blob","x":1,"y":1,"w":10,"h":10}', // unknown type
      "{not json",
      '{"id":"c","t":"rect","x":"abc","y":0,"w":10}', // bad x, no h
      '{"t":"text","x":1,"y":1,"w":10}', // no id
      '{"id":"e","t":"image","x":1,"y":1,"w":10,"h":10,"src":"https://evil.example/a.png"}', // net address
      '{"id":"f","t":"rect","x":1,"y":1,"w":10,"h":10,"fill":"red;background:url(x)"}', // unsafe colour
      '{"id":"ok","t":"rect","x":1,"y":1,"w":10,"h":10}',
    ].join("\n")
    const r = parseFrame(text)
    expect(r.ok).toBe(false)
    expect(r.frame!.elements.map((e) => e.id)).toEqual(["ok"])
    const lines = new Set(r.errors.map((e) => e.line))
    expect([...lines].sort()).toEqual([2, 3, 4, 5, 6, 7])
    expect(r.errors.filter((e) => e.line === 4).map((e) => e.field).sort()).toEqual(["h", "x"])
  })

  it("reports a header problem together with the element problems", () => {
    const r = parseFrame(['{"v":2,"screen":"web/x","dev":"M","w":0,"h":9999}', '{"id":"a","t":"rect","x":1,"y":1,"w":10}'].join("\n"))
    expect(r.frame).toBeNull()
    expect(r.errors.filter((e) => e.line === 1).map((e) => e.field).sort()).toEqual(["dev", "h", "screen", "v", "w"])
    expect(r.errors.some((e) => e.line === 2 && e.field === "h")).toBe(true)
  })

  it("is forgiving: 24, \"24px\", \"24\" are equal; unknown fields warn; a field of another type warns and is dropped", () => {
    const r = parseFrame([H, '{"id":"a","t":"rect","x":"24px","y":"24","w":24,"h":24,"zzz":1,"text":"no"}'].join("\n"))
    expect(r.ok).toBe(true)
    expect(r.frame!.elements[0]).toMatchObject({ x: 24, y: 24, w: 24 })
    expect(r.frame!.elements[0]).not.toHaveProperty("text")
    expect(r.warnings.map((w) => w.field).sort()).toEqual(["text", "zzz"])
    expect(r.warnings.find((w) => w.field === "text")!.hint).toMatch(/text belongs to/)
  })

  it("renames a duplicate id, sends a missing parent to the root, and hints at a token typo", () => {
    const r = parseFrame([H, '{"id":"c2","t":"rect","x":0,"y":0,"w":5,"h":5}', '{"id":"c2","t":"rect","x":0,"y":0,"w":5,"h":5,"fill":"$mutd"}', '{"id":"k","t":"rect","p":"nope","x":0,"y":0,"w":5,"h":5}'].join("\n"))
    expect(r.ok).toBe(true)
    expect(r.frame!.elements.map((e) => e.id)).toEqual(["c2", "c2_2", "k"])
    expect(r.frame!.elements[2]).not.toHaveProperty("p")
    expect(r.warnings.find((w) => w.field === "fill")).toMatchObject({ hint: "maybe $muted" })
    expect(r.warnings.some((w) => w.field === "p")).toBe(true)
  })

  it("needs the header first and never throws on junk", () => {
    expect(parseFrame("").ok).toBe(false)
    expect(parseFrame("[]\n42\nnull").errors.length).toBe(3)
    expect(parseFrame('{"id":"a","t":"rect","x":0,"y":0,"w":1,"h":1}').errors[0]!.message).toMatch(/header/)
  })

  it("caps the elements of one frame", () => {
    const body = Array.from({ length: CANVAS_LIMITS.elements + 5 }, (_, i) => `{"id":"e${i}","t":"rect","w":1,"h":1}`)
    const r = parseFrame([H, ...body].join("\n"))
    expect(r.ok).toBe(false)
    expect(r.errors.at(-1)!.message).toMatch(/more than 500/)
  })
})

describe("serializeFrame", () => {
  it("writes defaults out and keeps a fixed key order", () => {
    const r = parseFrame([H, '{"weight":400,"t":"text","size":16,"w":100,"x":0,"y":0,"text":"hi","id":"a","color":"$fg","align":"left"}'].join("\n"))
    expect(serializeFrame(r.frame!)).toBe(`{"v":1,"screen":"screen:web/orders.list","dev":"m390","w":390,"h":844,"title":"Каталог"}\n{"id":"a","t":"text","w":100,"text":"hi"}\n`)
  })

  it("round-trips the sample frames byte for byte and keeps z-order", () => {
    for (const { text } of sampleFrameTexts()) {
      const r = parseFrame(text)
      expect(r.errors).toEqual([])
      expect(r.warnings).toEqual([])
      expect(serializeFrame(r.frame!)).toBe(text)
    }
    const [catalog] = sampleFrames()
    expect(validateFrame(catalog!).ok).toBe(true)
  })

  it("keeps the numbers plain and rounded to hundredths", () => {
    const r = parseFrame([H, '{"id":"a","t":"rect","x":1.234567,"y":0,"w":10.005,"h":3}'].join("\n"))
    expect(serializeFrame(r.frame!)).toContain('"x":1.23,"w":10.01,"h":3')
  })
})
