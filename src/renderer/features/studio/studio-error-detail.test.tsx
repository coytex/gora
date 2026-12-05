// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest"
import { act } from "react"
import { createTranslator, type Translate } from "../../../shared/i18n"
import { catalogs } from "../../../shared/i18n/catalogs"

vi.mock("../../lib/i18n", async () => {
  const { createTranslator: create } = await import("../../../shared/i18n")
  const { catalogs: packs } = await import("../../../shared/i18n/catalogs")
  const translate = create(packs)
  return { useT: () => (key: string, params?: Record<string, string | number>) => translate("ru", key, params), useIntlLocale: () => "ru-RU" }
})

import { detailOf, engineErrorText, StudioErrorDetail } from "./studio-error-detail"
import { mountHost } from "./studio-test-dom"

const translate = createTranslator(catalogs)
const ru = ((key: string, params?: Record<string, string | number>) => translate("ru", key, params)) as unknown as Translate

describe("engineErrorText", () => {
  it("names a folder the engine cannot reach, and otherwise just says it did not start", () => {
    expect(engineErrorText({ code: "internal", message: "docker: Error response from daemon: error while creating mount source path: mkdir /srv/x: permission denied" }, ru)).toBe("Движок не запустился: нет доступа к папке моделей на сервере")
    expect(engineErrorText({ code: "internal", message: "something else" }, ru)).toBe("Движок не запустился")
    expect(engineErrorText({ code: "engine-start-failed", message: "sh: 1: exec: uvicorn: Permission denied" }, ru)).toBe("Движок не запустился: нет доступа к папке моделей на сервере")
    expect(engineErrorText({ code: "engine-out-of-memory", message: null }, ru)).toBe("Локальной модели не хватило памяти")
  })
})

describe("detailOf", () => {
  it("keeps real text and drops empty ones and language-pack keys", () => {
    expect(detailOf("  ffmpeg failed  ")).toBe("ffmpeg failed")
    expect(detailOf(null)).toBeNull()
    expect(detailOf("studio.error.localRestarted")).toBeNull()
    expect(detailOf("studioEngines.notInstalled")).toBeNull()
  })
})

describe("StudioErrorDetail", () => {
  it("hides the raw text behind «Подробности»", async () => {
    const dom = mountHost()
    await dom.render(<StudioErrorDetail message="connect ENETUNREACH 198.51.100.10:443" />)
    const details = dom.host.querySelector("details")!
    expect(details.open).toBe(false)
    expect(details.querySelector("summary")?.textContent).toBe("Подробности")
    expect(details.querySelector("pre")?.textContent).toBe("connect ENETUNREACH 198.51.100.10:443")
    await dom.render(<StudioErrorDetail message={null} />)
    expect(dom.host.querySelector("details")).toBeNull()
    await act(async () => dom.unmount())
  })
})
