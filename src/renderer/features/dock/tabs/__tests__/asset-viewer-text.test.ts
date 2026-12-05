import { describe, expect, it } from "vitest"
import { fenceLanguage, pageDocument } from "../asset-viewer-text"

describe("fenceLanguage", () => {
  it("maps file extensions onto loaded highlighter grammars", () => {
    expect(fenceLanguage("schema.sql")).toBe("sql")
    expect(fenceLanguage("a.yml")).toBe("yaml")
    expect(fenceLanguage("run.sh")).toBe("bash")
    expect(fenceLanguage("a.py")).toBe("python")
    expect(fenceLanguage("logo.svg")).toBe("xml")
    expect(fenceLanguage("a.csv")).toBe("plaintext")
    expect(fenceLanguage("Makefile")).toBe("")
  })
})

describe("pageDocument", () => {
  it("puts the CSP into <head>, after the doctype, or in front", () => {
    expect(pageDocument("<!doctype html><html><head><title>t</title></head></html>")).toMatch(/<head><meta http-equiv="Content-Security-Policy"/)
    expect(pageDocument("<!DOCTYPE html><p>x</p>")).toMatch(/^<!DOCTYPE html><meta http-equiv/)
    expect(pageDocument("<p>x</p>")).toMatch(/^<meta http-equiv/)
  })
})
