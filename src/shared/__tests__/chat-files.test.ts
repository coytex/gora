import { describe, expect, it } from "vitest"
import { chatViewKind, assetIdFromHref, chatFileIconKind, chatFileKind, isResolveError, findPathsInText, looksLikeFilePath, looksLikeServerPath } from "../chat-files"

describe("assetIdFromHref", () => {
  it("takes the id of a gora-asset link", () => {
    expect(assetIdFromHref("gora-asset://abcd1234")).toBe("abcd1234")
    expect(assetIdFromHref("GORA-ASSET://ABCD1234/")).toBe("abcd1234")
  })
  it("rejects anything else", () => {
    for (const href of ["https://x.com", "gora-asset://", "gora-asset://../x", "gora-asset://ab", "gora-asset://abcd1234/extra", "/srv/a.md", undefined, 3])
      expect(assetIdFromHref(href)).toBeNull()
  })
})

describe("looksLikeServerPath", () => {
  it("accepts absolute file paths under the usual server roots and ~/", () => {
    for (const path of ["/srv/gora/files/a.md", "/Users/me/Desktop/OSINT_отчет.md", "~/out/report.pdf", "/home/gora/x.zip", "/tmp/shot.png"])
      expect(looksLikeServerPath(path)).toBe(true)
  })
  it("rejects folders, URLs, commands, globs, traversal and plain words", () => {
    for (const text of ["/srv/gora/files", "/srv/gora/", "https://example.com/a.md", "npm run build", "/srv/a b/c.md", "/srv/*/c.md", "/srv/../etc/passwd.txt", "/usr/bin/env.sh", "~/", "a.md", " /srv/a/b.md", "/srv/a/b.md\n", ""])
      expect(looksLikeServerPath(text)).toBe(false)
  })
})

describe("chatFileKind", () => {
  it("knows the video the desktop player shows, by type or by name when the type says nothing", () => {
    expect(chatFileKind("video/mp4", "clip.mp4")).toBe("video")
    expect(chatFileKind("video/webm; codecs=vp9", "clip.webm")).toBe("video")
    expect(chatFileKind("video/quicktime", "clip.mov")).toBe("video")
    expect(chatFileKind("application/octet-stream", "clip.MP4")).toBe("video")
    expect(chatFileKind(null, "clip.m4v")).toBe("video")
    // A format the player does not read stays a plain file, with the video icon.
    expect(chatFileKind("video/x-msvideo", "clip.avi")).toBe("other")
    expect(chatFileIconKind("video/x-msvideo", "clip.avi")).toBe("video")
    expect(chatFileIconKind("video/mp4", "clip.mp4")).toBe("video")
    // The name alone never overrides a known type.
    expect(chatFileKind("text/plain", "notes.mp4")).toBe("text")
    expect(chatFileKind("image/png", "shot.mp4")).toBe("image")
  })
  it("knows the sound the desktop player plays, by type or by name; subtitles are text", () => {
    expect(chatFileKind("audio/mpeg", "a.mp3")).toBe("audio")
    expect(chatFileKind("audio/wav", "a.wav")).toBe("audio")
    expect(chatFileKind("audio/mp4", "a.m4a")).toBe("audio")
    expect(chatFileKind("audio/ogg; codecs=opus", "a.ogg")).toBe("audio")
    expect(chatFileKind("application/octet-stream", "A.FLAC")).toBe("audio")
    expect(chatFileKind(null, "voice.opus")).toBe("audio")
    expect(chatFileKind("text/plain", "notes.mp3")).toBe("text")
    expect(chatFileKind("application/octet-stream", "talk.srt")).toBe("text")
    expect(chatFileKind("application/x-subrip", "talk.srt")).toBe("text")
    expect(chatFileKind("text/vtt", "talk.vtt")).toBe("text")
    // A sound the player does not read stays a plain file, with the audio icon.
    expect(chatFileKind("audio/x-ms-wma", "a.wma")).toBe("other")
    expect(chatFileIconKind("audio/x-ms-wma", "a.wma")).toBe("audio")
    expect(chatFileIconKind("audio/mpeg", "a.mp3")).toBe("audio")
  })
  it("tells previewable kinds from the rest", () => {
    expect(chatFileKind("image/png", "a.png")).toBe("image")
    expect(chatFileKind("image/svg+xml", "a.svg")).toBe("other")
    expect(chatFileKind("application/pdf", "a.pdf")).toBe("pdf")
    expect(chatFileKind("application/octet-stream", "a.pdf")).toBe("pdf")
    expect(chatFileKind("text/markdown", "a.md")).toBe("text")
    expect(chatFileKind("application/json", "a.json")).toBe("text")
    expect(chatFileKind("application/octet-stream", "data.csv")).toBe("text")
    expect(chatFileKind("text/csv; charset=utf-8", "x")).toBe("text")
    expect(chatFileKind("text/html", "a.html")).toBe("other")
    expect(chatFileKind("application/zip", "a.zip")).toBe("other")
  })
  it("picks an icon family", () => {
    expect(chatFileIconKind("application/zip", "a.zip")).toBe("archive")
    expect(chatFileIconKind("application/vnd.android.package-archive", "a.apk")).toBe("archive")
    expect(chatFileIconKind("text/x-python", "a.py")).toBe("text")
    expect(chatFileIconKind("application/octet-stream", "a.py")).toBe("code")
    expect(chatFileIconKind("image/png", "a.png")).toBe("image")
    expect(chatFileIconKind("application/octet-stream", "blob")).toBe("other")
  })
})

describe("isResolveError", () => {
  it("separates the error shape of resolvePath", () => {
    expect(isResolveError({ error: "outside" })).toBe(true)
    expect(isResolveError({ assetId: "a", name: "n", mime: "m", size: 1 })).toBe(false)
  })
})

describe("file paths in prose", () => {
  it("accepts project-relative and absolute paths with a folder and an extension", () => {
    for (const p of ["src/main/a.ts", "docs/plan.md", "./out/report.pdf", "/srv/x/y.csv", "~/notes/отчёт.md", "docs/Мой файл.md".replace(" ", "_")])
      expect(looksLikeFilePath(p)).toBe(true)
  })
  it("a lone file name counts only when asked", () => {
    expect(looksLikeFilePath("README.md")).toBe(false)
    expect(looksLikeFilePath("README.md", { bare: true })).toBe(true)
    expect(looksLikeFilePath("v1.2", { bare: true })).toBe(false)
  })
  it("rejects URLs, parent hops, folders, commands and versions", () => {
    for (const p of ["https://x.com/a.html", "../a/b.ts", "src/main/", "npm run build", "mailto:a@b.co", "1.2.3", "a b/c.ts", "//cdn/x.js"]) expect(looksLikeFilePath(p, { bare: true })).toBe(false)
  })
  it("finds paths in a sentence and leaves URLs, hosts and prose slashes alone", () => {
    const text = "Смотри src/main/a.ts, потом (docs/plan.md). Или /srv/x/y.csv. Сайт https://example.com/a/b.html и example.org/c/d.html, да/нет, 10/12"
    expect(findPathsInText(text).map((hit) => hit.path)).toEqual(["src/main/a.ts", "docs/plan.md", "/srv/x/y.csv"])
    const hit = findPathsInText("см. src/a.ts.")[0]!
    expect("см. src/a.ts.".slice(hit.start, hit.end)).toBe("src/a.ts")
  })
  it("caps the number of paths per text run", () => {
    expect(findPathsInText(Array.from({ length: 20 }, (_, i) => `a/b${i}.ts`).join(" ")).length).toBe(8)
  })
})

describe("chatViewKind", () => {
  it("shows markdown, pages, source files and the card kinds; the rest opens on the computer", () => {
    expect(chatViewKind("text/markdown", "a.md")).toBe("markdown")
    expect(chatViewKind("text/html", "a.html")).toBe("html")
    expect(chatViewKind("application/octet-stream", "page.htm")).toBe("html")
    expect(chatViewKind("application/octet-stream", "orders.ts")).toBe("code")
    expect(chatViewKind("application/sql", "schema.sql")).toBe("code")
    expect(chatViewKind("image/svg+xml", "logo.svg")).toBe("code")
    expect(chatViewKind("application/json", "a.json")).toBe("code")
    expect(chatViewKind("image/png", "a.png")).toBe("image")
    expect(chatViewKind("application/pdf", "a.pdf")).toBe("pdf")
    expect(chatViewKind("video/mp4", "a.mp4")).toBe("video")
    expect(chatViewKind("audio/mpeg", "a.mp3")).toBe("audio")
    expect(chatViewKind("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "b.xlsx")).toBe("office")
    expect(chatViewKind("application/zip", "b.zip")).toBe("other")
  })
})
