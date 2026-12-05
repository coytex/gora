import JSZip from "jszip"

/** A minimal hand-built pptx (title placeholder split over two runs, bullets, optional table and notes). */
export async function makePptx(slides: Array<{ title: string; body: string[]; notes?: string; table?: string[][] }>): Promise<Buffer> {
  const zip = new JSZip()
  const ns = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"'
  zip.file("[Content_Types].xml", '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>')
  zip.file("ppt/presentation.xml", `<?xml version="1.0"?><p:presentation ${ns}><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 1}"/>`).join("")}</p:sldIdLst><p:sldSz cx="9144000" cy="5143500"/></p:presentation>`)
  zip.file("ppt/_rels/presentation.xml.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${slides.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"/>`).join("")}</Relationships>`)
  slides.forEach((s, i) => {
    const sp = (id: number, ph: string, x: number, y: number, w: number, h: number, paras: string) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="s${id}"/><p:cNvSpPr/><p:nvPr><p:ph type="${ph}"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/>${paras}</p:txBody></p:sp>`
    const para = (text: string, bullet = false) => `<a:p>${bullet ? '<a:pPr><a:buChar char="•"/></a:pPr>' : ""}<a:r><a:rPr lang="en-US" sz="2000"/><a:t>${text}</a:t></a:r></a:p>`
    // title split over two runs to exercise cross-run replacement
    const half = Math.ceil(s.title.length / 2)
    const titleP = `<a:p><a:r><a:t>${s.title.slice(0, half)}</a:t></a:r><a:r><a:rPr b="1"/><a:t>${s.title.slice(half)}</a:t></a:r></a:p>`
    const table = s.table ? `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="9" name="t"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="500000" y="3000000"/><a:ext cx="6000000" cy="1000000"/></p:xfrm><a:graphic><a:graphicData><a:tbl>${s.table.map((r) => `<a:tr>${r.map((c) => `<a:tc><a:txBody><a:bodyPr/>${para(c)}</a:txBody></a:tc>`).join("")}</a:tr>`).join("")}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>` : ""
    zip.file(`ppt/slides/slide${i + 1}.xml`, `<?xml version="1.0"?><p:sld ${ns}><p:cSld><p:spTree>${sp(2, "title", 457200, 300000, 8000000, 800000, titleP)}${sp(3, "body", 457200, 1300000, 8000000, 1600000, s.body.map((b) => para(b, true)).join(""))}${table}</p:spTree></p:cSld></p:sld>`)
    if (s.notes) {
      zip.file(`ppt/slides/_rels/slide${i + 1}.xml.rels`, `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${i + 1}.xml"/></Relationships>`)
      zip.file(`ppt/notesSlides/notesSlide${i + 1}.xml`, `<?xml version="1.0"?><p:notes ${ns}><p:cSld><p:spTree>${sp(2, "body", 0, 0, 1, 1, para(s.notes))}</p:spTree></p:cSld></p:notes>`)
    }
  })
  return zip.generateAsync({ type: "nodebuffer" })
}

/** Rewrites the uncompressed size of every big (over 1 MB) entry in its local and central zip header: a header that lies about what the entry inflates to. */
export function lieAboutSize(zip: Buffer, declared: number): Buffer {
  const out = Buffer.from(zip)
  for (let i = 0; i + 30 < out.length; i++) {
    if (out.readUInt32LE(i) === 0x04034b50 && out.readUInt32LE(i + 22) > 1048576) out.writeUInt32LE(declared, i + 22)
    else if (out.readUInt32LE(i) === 0x02014b50 && out.readUInt32LE(i + 24) > 1048576) out.writeUInt32LE(declared, i + 24)
  }
  return out
}
