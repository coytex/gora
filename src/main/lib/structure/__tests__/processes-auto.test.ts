import { describe, expect, it } from "vitest"
import type { StructureItemView } from "../../../../shared/structure"
import { catalogs } from "../../../../shared/i18n/catalogs"
import { createTranslator } from "../../../../shared/i18n"
import { autoProcesses, isStaticFileRoute } from "../extract/processes-auto"

const translate = createTranslator(catalogs)
const ru = (key: string) => translate("ru", key)
const en = (key: string) => translate("en", key)

const ep = (method: string, path: string, resource: string, line: number, unit?: string): StructureItemView =>
  ({
    key: `endpoint:${method} ${path}`, kind: "endpoint", method, path, name: `${method} ${path}`, resource, unit,
    evidence: [{ file: "app.py", line }],
  }) as unknown as StructureItemView

describe("static-file routes", () => {
  it("recognises files by extension and static-ish first segments, GET only", () => {
    for (const path of ["/favicon.ico", "/img/logo.png", "/x/manifest.webmanifest", "/static/anything", "/assets/app", "/robots.txt", "/a/b.JS", "/favicon"]) {
      expect(isStaticFileRoute({ method: "GET", path }), path).toBe(true)
    }
    for (const path of ["/", "/api/users", "/orders/{}", "/report.pdf.html"]) expect(isStaticFileRoute({ method: "GET", path }), path).toBe(false)
    expect(isStaticFileRoute({ method: "POST", path: "/upload/a.png" })).toBe(false)
  })

  it("puts them into one named auto process and leaves the others alone", () => {
    const items = [
      ep("GET", "/favicon.ico", "favicon.ico", 1), ep("GET", "/apple-touch-icon.png", "apple-touch-icon.png", 2),
      ep("GET", "/static/logo.png", "static", 3), ep("GET", "/users", "users", 4), ep("POST", "/users", "users", 5),
    ]
    const list = autoProcesses(items, ru)
    expect(list.map((p) => p.id).sort()).toEqual(["auto-site-files", "auto-users"])
    const files = list.find((p) => p.id === "auto-site-files")!
    expect(files.name).toBe("Файлы сайта")
    expect(files.endpoints).toHaveLength(3)
    expect(list.find((p) => p.id === "auto-users")!.endpoints).toHaveLength(2)
    expect(autoProcesses(items, en).find((p) => p.id === "auto-site-files")!.name).toBe("Site files")
  })

  it("keeps one site-files process per unit", () => {
    const list = autoProcesses([ep("GET", "/a.css", "a.css", 1, "web"), ep("GET", "/b.css", "b.css", 1, "admin")], en)
    expect(list.map((p) => p.name).sort()).toEqual(["Site files (admin)", "Site files (web)"])
  })
})

describe("auto processes of a split backend", () => {
  it("names processes by the meaningful segment", () => {
    const items = [
      ep("GET", "/api/admin/a", "api/admin", 1), ep("GET", "/api/auth/a", "api/auth", 2), ep("GET", "/api/p2p/a", "api/p2p", 3),
      ep("GET", "/api/health", "api", 4), ep("GET", "/login", "login", 5), ep("GET", "/favicon.ico", "favicon.ico", 6),
    ]
    const list = autoProcesses(items, en)
    expect(list.map((p) => p.name).sort()).toEqual(["Admin", "Api", "Auth", "Login", "P2p", "Site files"])
    expect(list.map((p) => p.id)).toContain("auto-api-admin")
  })
  it("keeps the parent when two groups share the last segment", () => {
    const list = autoProcesses([ep("GET", "/api/admin/a", "api/admin", 1), ep("GET", "/v2/admin/a", "v2/admin", 2)], en)
    expect(list.map((p) => p.name).sort()).toEqual(["Api / admin", "V2 / admin"])
  })
})
