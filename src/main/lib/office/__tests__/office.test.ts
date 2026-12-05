/**
 * Office tools: create -> read back -> edit -> read back for docx, xlsx and pptx, the hostile-file refusals
 * (macros, zip bombs, DTDs, paths outside the project, charts that an edit would drop) and the in-app previews.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import JSZip from "jszip"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createChatFiles, type ChatFiles } from "../../chat-files/service"
import { previewOffice } from "../preview"
import { openSafeZip } from "../safe-zip"
import { replaceInParagraphs } from "../ooxml-text"
import { runOfficeTool } from "../tool"
import { OFFICE_LIMITS } from "../limits"
import { lieAboutSize, makePptx } from "./fixtures"
import { previewOfficeLimited } from "../preview-runner"
import { mimeFromName } from "../../assets/mime"
import { chatViewKind } from "../../../../shared/chat-files"

let base: string, project: string, outside: string, files: ChatFiles
const ctx = { chatId: "c1" }
const run = (args: Record<string, unknown>) => runOfficeTool(args, ctx, files) as Promise<Record<string, any>>

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "gora-office-")))
  project = join(base, "project"); outside = join(base, "outside")
  for (const dir of [project, outside, join(base, "profile"), join(base, "home")]) mkdirSync(dir, { recursive: true })
  files = createChatFiles({ store: () => { throw new Error("no store") }, chatRoots: () => [project], profileRoot: () => join(base, "profile"), homes: () => [join(base, "home")] })
})
afterEach(() => rmSync(base, { recursive: true, force: true }))

const p = (name: string) => join(project, name)

describe("docx: write -> read -> edit -> read", () => {
  it("round-trips Markdown (headings, lists, table, bold, link) and edits in place of the XML", async () => {
    const md = "# Quarterly report\n\nRevenue grew **12%** in *Q3*. See [site](https://example.com).\n\n- first point\n- second point\n\n1. step one\n2. step two\n\n| Region | Sales |\n| --- | --- |\n| North | 100 |\n| South | 80 |\n"
    const w = await run({ action: "write", path: p("report.docx"), markdown: md, header: "Acme", footer: "Confidential", pageNumbers: true })
    expect(w).toMatchObject({ ok: true, kind: "docx", tables: 1 })
    expect(existsSync(p("report.docx"))).toBe(true)

    const r1 = await run({ action: "read", path: p("report.docx") })
    expect(r1.markdown).toContain("# Quarterly report")
    expect(r1.markdown).toContain("**12%**")
    expect(r1.markdown).toContain("*Q3*")
    expect(r1.markdown).toContain("[site](https://example.com)")
    expect(r1.markdown).toContain("- first point\n- second point")
    expect(r1.markdown).toContain("1. step one\n2. step two")
    expect(r1.markdown).toMatch(/\| Region \| Sales \|\n\| --- \| --- \|\n\| North \| 100 \|\n\| South \| 80 \|/)
    expect(r1.markdown).toContain("Header: Acme")
    expect(r1.markdown).toContain("Footer: Confidential")

    const e = await run({ action: "edit", path: p("report.docx"), ops: [
      { op: "replace_text", find: "grew 12%", replace: "fell 3%" },
      { op: "set_table_cell", table: 0, row: 1, col: 1, text: "150" },
      { op: "add_table_row", table: 0, cells: ["East", "55"] },
      { op: "append_markdown", markdown: "## Outlook\n\nStable & *calm* <b>.\n\n- one\n- two" },
    ] })
    expect(e).toMatchObject({ ok: true, path: p("report (edited).docx") })
    expect(e.applied).toHaveLength(4)
    const r2 = await run({ action: "read", path: p("report (edited).docx") })
    expect(r2.markdown).toContain("Revenue fell 3% in")
    expect(r2.markdown).toContain("| North | 150 |")
    expect(r2.markdown).toContain("| East | 55 |")
    expect(r2.markdown).toContain("## Outlook")
    expect(r2.markdown).toContain("Stable & ")
    // the original is untouched
    expect((await run({ action: "read", path: p("report.docx") })).markdown).toContain("grew **12%**")
  })

  it("replaces text that Word split over several runs, keeping the first run's formatting", async () => {
    await run({ action: "write", path: p("runs.docx"), blocks: [{ type: "paragraph", runs: [{ text: "Hello " }, { text: "Wor", bold: true }, { text: "ld and more" }] }] })
    const e = await run({ action: "edit", path: p("runs.docx"), inPlace: true, ops: [{ op: "replace_text", find: "Hello World", replace: "Bye" }] })
    expect(e.ok).toBe(true)
    expect(e.backup).toMatch(/runs\.docx\.bak-\d{14}$/)
    expect(existsSync(e.backup)).toBe(true)
    expect((await run({ action: "read", path: p("runs.docx") })).markdown).toBe("Bye and more")
    const miss = await run({ action: "edit", path: p("runs.docx"), ops: [{ op: "replace_text", find: "absent", replace: "x" }] })
    expect(miss).toMatchObject({ ok: false, code: "not_found" })
  })

  it("refuses to overwrite without overwrite:true", async () => {
    await run({ action: "write", path: p("a.docx"), markdown: "one" })
    expect(await run({ action: "write", path: p("a.docx"), markdown: "two" })).toMatchObject({ ok: false, code: "exists" })
    expect((await run({ action: "write", path: p("a.docx"), markdown: "two", overwrite: true })).ok).toBe(true)
    expect((await run({ action: "read", path: p("a.docx") })).markdown).toBe("two")
  })

  it("reads typed blocks as json", async () => {
    await run({ action: "write", path: p("b.docx"), blocks: [{ type: "heading", level: 2, text: "Title" }, { type: "list", ordered: true, items: ["a", "b"] }, { type: "table", header: ["x"], rows: [["1"]] }, { type: "pagebreak" }, { type: "paragraph", text: "end", align: "center" }] })
    const r = await run({ action: "read", path: p("b.docx"), format: "json" })
    expect(r.blocks.map((b: any) => b.type)).toEqual(["heading", "list", "list", "table", "paragraph"])
    expect(r.blocks[1]).toMatchObject({ ordered: true, marker: "1." })
  })
})

describe("xlsx: write -> read -> edit -> read", () => {
  it("keeps formulas, text that looks like a formula, dates and formats", async () => {
    const w = await run({ action: "write", path: p("book.xlsx"), sheets: [
      { name: "Sales", headerRow: true, freeze: { rows: 1 }, autofilter: "A1:C1", columns: [{ width: 18 }, { numFmt: "#,##0.00" }, {}], rows: [
        ["Item", "Price", "Qty"], ["Tea", 3.5, 4], ["Coffee", 4.25, 2], ["Total", { f: "SUM(B2:B3)", v: 7.75 }, { f: "SUM(C2:C3)" }], ["=1+1", { date: "2026-01-31" }, true],
      ], merges: ["D1:E1"], styles: [{ range: "A4:C4", bold: true }] },
      { name: "Notes", rows: [["hello"]] },
    ] })
    expect(w).toMatchObject({ ok: true, kind: "xlsx", sheets: [{ name: "Sales", rows: 5, cols: 5 }, { name: "Notes", rows: 1, cols: 1 }] })
    const zip = await openSafeZip(readFileSync(p("book.xlsx")))
    expect(await zip.readText("xl/workbook.xml")).toContain("fullCalcOnLoad")

    const r1 = await run({ action: "read", path: p("book.xlsx") })
    expect(r1.sheetNames).toEqual(["Sales", "Notes"])
    expect(r1.markdown).toContain("| Tea | 3.5 | 4 |")
    expect(r1.markdown).toContain("B4 =SUM(B2:B3) → 7.75")
    expect(r1.markdown).toContain("C4 =SUM(C2:C3) (no cached value)")
    expect(r1.markdown).toContain("| =1+1 | 2026-01-31 | true |")
    const j = await run({ action: "read", path: p("book.xlsx"), format: "json", sheet: "Sales" })
    expect(j.sheets).toHaveLength(1)
    expect(j.sheets[0].formulas.map((f: any) => f.ref)).toEqual(["B4", "C4"])
    // "=1+1" stayed a string, not a formula
    expect(j.sheets[0].formulas.some((f: any) => f.ref === "A5")).toBe(false)

    const e = await run({ action: "edit", path: p("book.xlsx"), ops: [
      { op: "set_cells", sheet: "Sales", cells: [{ ref: "B2", value: 5 }, { ref: "A6", value: "Sugar" }, { ref: "B6", value: { f: "B2*2" } }] },
      { op: "rename_sheet", from: "Notes", to: "Memo" },
      { op: "add_sheet", name: "Extra", rows: [["k", "v"], ["a", 1]], headerRow: true },
      { op: "set_format", sheet: "Sales", range: "B2:B3", style: { numFmt: "0.0", fill: "#FFF2CC" } },
    ] })
    expect(e).toMatchObject({ ok: true, path: p("book (edited).xlsx") })
    const r2 = await run({ action: "read", path: p("book (edited).xlsx") })
    expect(r2.sheetNames).toEqual(["Sales", "Memo", "Extra"])
    expect(r2.markdown).toContain("| Tea | 5 | 4 |")
    expect(r2.markdown).toContain("| Sugar |")
    expect(r2.markdown).toContain("B6 =B2*2")
    expect(r2.markdown).toContain("B4 =SUM(B2:B3)")
  })

  it("windows large sheets and says how much was shown", async () => {
    const rows = Array.from({ length: 300 }, (_, i) => [i + 1, `r${i + 1}`])
    await run({ action: "write", path: p("big.xlsx"), sheets: [{ name: "Data", rows }] })
    const r = await run({ action: "read", path: p("big.xlsx") })
    expect(r.truncated).toBe(true)
    expect(r.markdown).toContain("shown 200 of 300 rows")
    const w = await run({ action: "read", path: p("big.xlsx"), range: "A250:B252" })
    expect(w.markdown).toContain("| 250 | r250 |")
    expect(w.markdown).not.toContain("| 253 |")
  })

  it("refuses dangerous formulas and bad sheet names", async () => {
    for (const f of ["WEBSERVICE(\"http://x\")", "'[ext.xlsx]Sheet1'!A1", "cmd|' /c calc'!A1", "DDE(\"a\",\"b\",\"c\")"]) {
      expect(await run({ action: "write", path: p("bad.xlsx"), sheets: [{ name: "S", rows: [[{ f }]] }] })).toMatchObject({ ok: false, code: "formula" })
    }
    expect((await run({ action: "write", path: p("bad.xlsx"), sheets: [{ name: "a/b", rows: [[1]] }] })).ok).toBe(false)
    expect(existsSync(p("bad.xlsx"))).toBe(false)
  })

  it("refuses to edit a workbook with charts, pivots or drawings", async () => {
    await run({ action: "write", path: p("c.xlsx"), sheets: [{ name: "S", rows: [[1]] }] })
    const zip = await JSZip.loadAsync(readFileSync(p("c.xlsx")))
    zip.file("xl/charts/chart1.xml", "<c/>")
    writeFileSync(p("chart.xlsx"), await zip.generateAsync({ type: "nodebuffer" }))
    const e = await run({ action: "edit", path: p("chart.xlsx"), ops: [{ op: "set_cells", sheet: "S", cells: [{ ref: "A1", value: 2 }] }] })
    expect(e).toMatchObject({ ok: false, code: "unsupported_parts" })
    expect(e.error).toContain("charts")
    expect(existsSync(p("chart (edited).xlsx"))).toBe(false)
    // reading is still fine
    expect((await run({ action: "read", path: p("chart.xlsx") })).ok).toBe(true)
  })
})

describe("pptx: read and edit", () => {
  it("reads title, bullets, table and notes per slide, and replaces text across runs", async () => {
    writeFileSync(p("deck.pptx"), await makePptx([
      { title: "Launch plan", body: ["Ship beta", "Collect feedback"], notes: "Say hello", table: [["Phase", "Date"], ["Beta", "May"]] },
      { title: "Budget", body: ["Fits"] },
    ]))
    const r1 = await run({ action: "read", path: p("deck.pptx") })
    expect(r1.slides).toBe(2)
    expect(r1.markdown).toContain("## Slide 1: Launch plan")
    expect(r1.markdown).toContain("- Ship beta\n- Collect feedback")
    expect(r1.markdown).toContain("| Phase | Date |")
    expect(r1.markdown).toContain("Notes: Say hello")
    expect(r1.markdown).toContain("## Slide 2: Budget")

    const e = await run({ action: "edit", path: p("deck.pptx"), ops: [{ op: "replace_text", find: "Launch plan", replace: "Release plan" }, { op: "replace_text", find: "hello", replace: "welcome" }, { op: "replace_text", find: "Fits", replace: "Over", slide: 2 }] })
    expect(e, JSON.stringify(e)).toMatchObject({ ok: true, path: p("deck (edited).pptx") })
    const r2 = await run({ action: "read", path: p("deck (edited).pptx") })
    expect(r2.markdown).toContain("## Slide 1: Release plan")
    expect(r2.markdown).toContain("Notes: Say welcome")
    expect(r2.markdown).toContain("- Over")
    expect((await run({ action: "edit", path: p("deck.pptx"), ops: [{ op: "replace_text", find: "x", replace: "y", slide: 9 }] })).code).toBe("not_found")
  })
})

describe("hostile files and paths", () => {
  it("refuses macro and legacy formats by extension and macro parts by content", async () => {
    expect(await run({ action: "read", path: p("m.xlsm") })).toMatchObject({ ok: false, code: "macro" })
    expect(await run({ action: "write", path: p("m.docm"), markdown: "x" })).toMatchObject({ ok: false, code: "macro" })
    expect(await run({ action: "read", path: p("old.doc") })).toMatchObject({ ok: false, code: "legacy" })
    await run({ action: "write", path: p("ok.docx"), markdown: "x" })
    const zip = await JSZip.loadAsync(readFileSync(p("ok.docx")))
    zip.file("word/vbaProject.bin", "MZ")
    writeFileSync(p("vba.docx"), await zip.generateAsync({ type: "nodebuffer" }))
    expect(await run({ action: "read", path: p("vba.docx") })).toMatchObject({ ok: false, code: "macro" })
    expect(await run({ action: "edit", path: p("vba.docx"), ops: [{ op: "replace_text", find: "x", replace: "y" }] })).toMatchObject({ ok: false, code: "macro" })
  })

  it("rejects a zip bomb (one huge entry) and an archive with too many entries", async () => {
    const bomb = new JSZip()
    bomb.file("word/document.xml", Buffer.alloc(OFFICE_LIMITS.zipEntryBytes + 1024 * 1024, 0x61))
    writeFileSync(p("bomb.docx"), await bomb.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }))
    expect(await run({ action: "read", path: p("bomb.docx") })).toMatchObject({ ok: false, code: "zip_bomb" })

    const ratio = new JSZip()
    ratio.file("word/document.xml", Buffer.alloc(8 * 1024 * 1024, 0x61))
    const ratioBuf = await ratio.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 9 } })
    await expect(openSafeZip(ratioBuf)).rejects.toMatchObject({ code: "zip_bomb" })

    const many = new JSZip()
    for (let i = 0; i <= OFFICE_LIMITS.zipEntries; i++) many.file(`f${i}.txt`, "x")
    await expect(openSafeZip(await many.generateAsync({ type: "nodebuffer" }))).rejects.toMatchObject({ code: "zip_bomb" })
  })

  it("rejects a DTD / entity declaration in the XML and over-deep nesting", async () => {
    await run({ action: "write", path: p("x.docx"), markdown: "x" })
    const zip = await JSZip.loadAsync(readFileSync(p("x.docx")))
    zip.file("word/document.xml", '<?xml version="1.0"?><!DOCTYPE d [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;&a;">]><w:document xmlns:w="w"><w:body><w:p><w:r><w:t>&b;</w:t></w:r></w:p></w:body></w:document>')
    writeFileSync(p("xxe.docx"), await zip.generateAsync({ type: "nodebuffer" }))
    expect(await run({ action: "read", path: p("xxe.docx") })).toMatchObject({ ok: false, code: "unsafe_xml" })
    zip.file("word/document.xml", `<w:document xmlns:w="w"><w:body>${"<w:x>".repeat(250)}${"</w:x>".repeat(250)}</w:body></w:document>`)
    writeFileSync(p("deep.docx"), await zip.generateAsync({ type: "nodebuffer" }))
    expect(await run({ action: "read", path: p("deep.docx") })).toMatchObject({ ok: false, code: "unsafe_xml" })
  })

  it("refuses paths outside the project, private files, and files that are not Office packages", async () => {
    writeFileSync(join(outside, "secret.docx"), "x")
    expect((await run({ action: "read", path: join(outside, "secret.docx") })).ok).toBe(false)
    expect((await run({ action: "write", path: join(outside, "new.docx"), markdown: "x" })).ok).toBe(false)
    expect(existsSync(join(outside, "new.docx"))).toBe(false)
    expect((await run({ action: "write", path: "../outside/new2.docx", markdown: "x" })).ok).toBe(false)
    writeFileSync(p("fake.docx"), "this is not a zip")
    expect(await run({ action: "read", path: p("fake.docx") })).toMatchObject({ ok: false, code: "corrupt" })
    expect((await run({ action: "write", path: p("n.pptx"), markdown: "x" })).error).toContain("presentation tool")
  })

  it("refuses non-http links in written documents", async () => {
    const r = await run({ action: "write", path: p("l.docx"), blocks: [{ type: "paragraph", runs: [{ text: "x", href: "file:///etc/passwd" }] }] })
    expect(r.ok).toBe(false)
    // Markdown links with another scheme degrade to plain text
    await run({ action: "write", path: p("l2.docx"), markdown: "[x](javascript:alert(1))" })
    expect((await run({ action: "read", path: p("l2.docx") })).markdown).not.toContain("](javascript")
  })
})

describe("preview", () => {
  it("renders docx to a sandbox-ready page with a CSP, without scripts or unsafe links", async () => {
    await run({ action: "write", path: p("p.docx"), markdown: "# Heading\n\nSome **bold** text and [a link](https://example.com).\n\n| a | b |\n| - | - |\n| 1 | 2 |" })
    const pv = await previewOffice(readFileSync(p("p.docx")), "p.docx", { useSoffice: false })
    expect(pv).toMatchObject({ kind: "html", officeKind: "docx", simplified: false })
    expect(pv.html).toContain("Content-Security-Policy")
    expect(pv.html).toContain("<h1>")
    expect(pv.html).toContain("<strong>bold</strong>")
    expect(pv.html).toContain("<table>")
    expect(pv.html).not.toContain("<script")
  })

  it("renders xlsx as one page per visible sheet with limits and formula titles", async () => {
    await run({ action: "write", path: p("p.xlsx"), sheets: [{ name: "A", headerRow: true, rows: [["h1", "h2"], [1234.5, { f: "A2*2", v: 2469 }]], columns: [{ numFmt: "#,##0.00" }] }, { name: "Wide", rows: [Array.from({ length: 60 }, (_, i) => i)] }] })
    const pv = await previewOffice(readFileSync(p("p.xlsx")), "p.xlsx", { useSoffice: false })
    expect(pv.kind).toBe("sheets")
    expect(pv.sheets!.map((s) => s.name)).toEqual(["A", "Wide"])
    expect(pv.sheets![0]!.html).toContain("1,234.50")
    expect(pv.sheets![0]!.html).toContain('title="=A2*2"')
    expect(pv.sheets![0]!.html).toContain("Content-Security-Policy")
    expect(pv.sheets![1]).toMatchObject({ truncated: true, cols: 60 })
    expect(pv.sheets![1]!.html).toContain("of 60 columns")
    expect(pv.truncated).toBe(true)
  })

  it("renders pptx slides as positioned blocks and flags the simplified view", async () => {
    const pv = await previewOffice(await makePptx([{ title: "Hello deck", body: ["One", "Two &lt;b&gt;&amp;"], table: [["x", "y"], ["1", "2"]] }]), "d.pptx", { useSoffice: false })
    expect(pv).toMatchObject({ kind: "slides", simplified: true })
    expect(pv.html).toMatch(/Hello<\/span><span[^>]*> deck/)
    expect(pv.html).toContain("Two &lt;b&gt;&amp;")
    expect(pv.html).toContain('class="slide"')
    expect(pv.html).toMatch(/left:[\d.]+%;top:[\d.]+%;width:[\d.]+%;height:[\d.]+%/)
    expect(pv.html).toContain("<th>x</th>")
    expect(pv.html).not.toContain("<script")
  })

  it("refuses macros and bombs in the preview too", async () => {
    await expect(previewOffice(Buffer.from("nope"), "x.docx", { useSoffice: false })).rejects.toMatchObject({ code: "corrupt" })
    await expect(previewOffice(Buffer.from("x"), "x.xlsm", { useSoffice: false })).rejects.toMatchObject({ code: "macro" })
  })
})

describe("lying headers (zip bombs whose header declares a small size)", () => {
  const BIG = OFFICE_LIMITS.zipEntryBytes + 10 * 1024 * 1024
  async function bomb(kind: "xlsx" | "docx"): Promise<Buffer> {
    const zip = new JSZip()
    zip.file("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
    if (kind === "xlsx") {
      zip.file("xl/workbook.xml", '<?xml version="1.0"?><workbook/>')
      zip.file("xl/worksheets/sheet1.xml", Buffer.alloc(BIG, 0x20))
    } else zip.file("word/document.xml", Buffer.alloc(BIG, 0x20))
    const real = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" })
    expect(real.length).toBeLessThan(OFFICE_LIMITS.readBytes)
    return lieAboutSize(real, 1000)
  }
  // the entry really inflates to BIG bytes, the header says 1000: the declared checks all pass, the counted one must not
  it("openSafeZip counts the real size for xlsx and docx", async () => {
    await expect(openSafeZip(await bomb("xlsx"))).rejects.toMatchObject({ code: "zip_bomb" })
    await expect(openSafeZip(await bomb("docx"))).rejects.toMatchObject({ code: "zip_bomb" })
  })
  it("xlsx and docx read, edit and preview are refused before exceljs or mammoth inflate anything", async () => {
    writeFileSync(p("lie.xlsx"), await bomb("xlsx"))
    writeFileSync(p("lie.docx"), await bomb("docx"))
    for (const name of ["lie.xlsx", "lie.docx"]) {
      expect(await run({ action: "read", path: p(name) })).toMatchObject({ ok: false, code: "zip_bomb" })
      expect(await run({ action: "edit", path: p(name), ops: name.endsWith("xlsx") ? [{ op: "add_sheet", name: "x" }] : [{ op: "replace_text", find: "a", replace: "b" }] })).toMatchObject({ ok: false, code: "zip_bomb" })
      await expect(previewOffice(readFileSync(p(name)), name, { useSoffice: false })).rejects.toMatchObject({ code: "zip_bomb" })
      await expect(previewOfficeLimited(readFileSync(p(name)), name, { useSoffice: false })).rejects.toMatchObject({ code: "zip_bomb" })
    }
  }, 60_000)
  it("a lying header on entries under the per-entry cap is refused too (mismatch or total), after at most one entry", async () => {
    const zip = new JSZip()
    zip.file("xl/workbook.xml", "<workbook/>")
    // 5 entries x 49 MB real, each declared tiny: no single entry is over the cap; the first is refused as corrupt (size mismatch)
    for (let i = 0; i < 5; i++) zip.file(`xl/worksheets/sheet${i}.xml`, Buffer.alloc(49 * 1024 * 1024, 0x20))
    const lied = lieAboutSize(await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }), 1000)
    await expect(openSafeZip(lied)).rejects.toMatchObject({ code: expect.stringMatching(/^(zip_bomb|corrupt)$/) })
  }, 60_000)
})

describe("preview runner: hard memory and time cap", () => {
  const worker = (body: string) => { const path = join(base, `w${Math.random().toString(36).slice(2)}.cjs`); writeFileSync(path, body); return path }
  it("kills a worker that exceeds the heap cap and refuses with code memory", async () => {
    const path = worker("const keep=[];for(;;){keep.push(new Array(1e6).fill(Math.random()))}")
    await expect(previewOfficeLimited(Buffer.from("x"), "x.docx", { workerPath: path, heapMb: 48, timeoutMs: 30_000 })).rejects.toMatchObject({ code: "memory" })
  }, 60_000)
  it("stops a worker that runs too long", async () => {
    const path = worker("for(;;){}")
    await expect(previewOfficeLimited(Buffer.from("x"), "x.docx", { workerPath: path, timeoutMs: 400 })).rejects.toMatchObject({ code: "timeout" })
  })
  it("hands back the worker's result and its refusals", async () => {
    const ok = worker('require("node:worker_threads").parentPort.postMessage({ok:true,preview:{kind:"html",officeKind:"docx",html:"<p>hi</p>",warnings:[],truncated:false,simplified:false}})')
    expect(await previewOfficeLimited(Buffer.from("x"), "x.docx", { workerPath: ok })).toMatchObject({ kind: "html", html: "<p>hi</p>" })
    const no = worker('require("node:worker_threads").parentPort.postMessage({ok:false,message:"nope",code:"zip_bomb"})')
    await expect(previewOfficeLimited(Buffer.from("x"), "x.docx", { workerPath: no })).rejects.toMatchObject({ code: "zip_bomb", message: "nope" })
  })
})

describe("edit never silently replaces a file", () => {
  it("a second edit gets a new name and an outPath onto an existing file needs overwrite", async () => {
    await run({ action: "write", path: p("e.docx"), markdown: "alpha" })
    const e1 = await run({ action: "edit", path: p("e.docx"), ops: [{ op: "replace_text", find: "alpha", replace: "beta" }] })
    const e2 = await run({ action: "edit", path: p("e.docx"), ops: [{ op: "replace_text", find: "alpha", replace: "gamma" }] })
    expect(e1.path).toMatch(/e \(edited\)\.docx$/)
    expect(e2.path).toMatch(/e \(edited 2\)\.docx$/)
    expect((await run({ action: "read", path: e1.path })).markdown).toBe("beta")
    expect((await run({ action: "read", path: e2.path })).markdown).toBe("gamma")
    await run({ action: "write", path: p("other.docx"), markdown: "keep me" })
    const clash = await run({ action: "edit", path: p("e.docx"), outPath: p("other.docx"), ops: [{ op: "replace_text", find: "alpha", replace: "x" }] })
    expect(clash).toMatchObject({ ok: false, code: "exists" })
    expect((await run({ action: "read", path: p("other.docx") })).markdown).toBe("keep me")
    expect((await run({ action: "edit", path: p("e.docx"), outPath: p("other.docx"), overwrite: true, ops: [{ op: "replace_text", find: "alpha", replace: "x" }] })).ok).toBe(true)
  })
})

describe("replace_text separators and case folding", () => {
  const w = (inner: string) => `<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr>${inner}</w:p>`
  it("does not match across a tab or a line break and keeps them", () => {
    const xml = w('<w:r><w:t>a</w:t><w:tab/><w:t>b</w:t></w:r><w:r><w:t>ab</w:t></w:r>')
    const r = replaceInParagraphs(xml, "w", "ab", "X")
    expect(r.count).toBe(1)
    expect(r.xml).toContain("<w:tab/>")
    expect(r.xml).toMatch(/<w:t[^>]*>a<\/w:t><w:tab\/><w:t[^>]*>b<\/w:t>/)
    expect(replaceInParagraphs(w('<w:r><w:t>a</w:t><w:br/><w:t>b</w:t></w:r>'), "w", "ab", "X").count).toBe(0)
    expect(replaceInParagraphs(w('<w:r><w:t>Hel</w:t><w:t>lo</w:t></w:r>'), "w", "Hello", "Bye").count).toBe(1)
  })
  it("case-insensitive search keeps offsets when lower-casing changes a length", () => {
    const xml = w("<w:r><w:t>İx Target</w:t></w:r>")
    const r = replaceInParagraphs(xml, "w", "target", "Done", { matchCase: false })
    expect(r.count).toBe(1)
    expect(r.xml).toContain("İx Done")
  })
})

describe("viewer wiring", () => {
  it("knows Office mime types and opens them in the office viewer", () => {
    expect(mimeFromName("a.docx")).toContain("wordprocessingml")
    expect(mimeFromName("a.xlsx")).toContain("spreadsheetml")
    expect(mimeFromName("a.pptx")).toContain("presentationml")
    for (const name of ["a.docx", "b.XLSX", "c.pptx"]) expect(chatViewKind(mimeFromName(name), name)).toBe("office")
    expect(chatViewKind("application/octet-stream", "a.docx")).toBe("office")
    expect(chatViewKind("application/pdf", "a.pdf")).toBe("pdf")
  })
})
