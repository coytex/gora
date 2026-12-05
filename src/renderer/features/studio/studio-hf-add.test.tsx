// @vitest-environment jsdom
import React, { act } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const api = vi.hoisted(() => ({
  calls: [] as Array<[string, unknown]>,
  inspect: null as null | ((input: { url: string; purpose?: string }) => Promise<unknown>),
  plan: null as null | ((input: unknown) => Promise<unknown>),
  installResult: { engineId: "sdcpp", modelId: "gora-user-x" } as unknown,
  installFail: null as Error | null,
  token: { set: false, tail: null } as { set: boolean; tail: string | null },
  invalidate: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  opened: [] as string[],
}))
vi.mock("../../lib/i18n", async () => {
  const { createTranslator } = await import("../../../shared/i18n")
  const { catalogs } = await import("../../../shared/i18n/catalogs")
  const translate = createTranslator(catalogs)
  return { useT: () => (key: string, params?: Record<string, string | number>) => translate("ru", key, params), useIntlLocale: () => "ru-RU" }
})
vi.mock("sonner", () => ({ toast: { error: api.toastError, success: api.toastSuccess } }))
vi.mock("../../lib/trpc", () => {
  const mutation = (name: string, fail?: () => Error | null, result?: () => unknown) => ({
    useMutation: () => ({ isPending: false, mutateAsync: async (input?: unknown) => { api.calls.push([name, input]); const error = fail?.(); if (error) throw error; return result ? result() : undefined } }),
  })
  const inval = { invalidate: api.invalidate }
  return {
    trpc: {
      useUtils: () => ({
        studio: {
          engines: inval, catalog: inval, providers: inval,
          engineHfInspect: { fetch: (input: { url: string; purpose?: string }) => { api.calls.push(["inspect", input]); return api.inspect!(input) } },
          engineHfPlan: { fetch: (input: unknown) => { api.calls.push(["plan", input]); return api.plan!(input) } },
          engineHfTokenStatus: inval,
        },
      }),
      studio: {
        engineHfTokenStatus: { useQuery: () => ({ data: api.token, isLoading: false, isError: false }) },
        engineHfTokenSet: mutation("tokenSet"), engineHfTokenClear: mutation("tokenClear"),
        engineHfInstall: mutation("hfInstall", () => api.installFail, () => api.installResult),
        engineInstall: mutation("engineInstall"), engineCancelInstall: mutation("cancel"), engineInstallModel: mutation("installModel"), engineRemoveModel: mutation("removeModel"),
      },
    },
  }
})

import type { Translate } from "../../../shared/i18n"
import type { StudioEngineFile, StudioEnginesOverview, StudioHfFit, StudioHfPlan, StudioHfPreview } from "../../../shared/studio-engines"
import { StudioHfAdd } from "./studio-hf-add"
import { StudioEngineCard } from "./studio-engine-card"
import { companionCandidates, initialSelection, installInput, licenseOf, missingSlots, reasonText } from "./studio-hf-model"
import { modelSpec, spec, status } from "./studio-engines-fixtures"
import { click, mountHost, typeInto } from "./studio-test-dom"

const GB = 2 ** 30
const SHA = "a".repeat(40)
const host = { ramAvailableBytes: 60 * GB, diskFreeBytes: 900 * GB, diskBudgetBytes: 100 * GB, diskUsedBytes: 2 * GB, cgroupCpu: true }
const overview = (patch: Partial<StudioEnginesOverview> = {}): StudioEnginesOverview => ({
  specs: [spec(), spec({ id: "sdcpp", api: "sdcpp", kinds: ["image"], models: [] })],
  engines: [status(), status({ id: "sdcpp", models: [] })],
  host, ...patch,
})
const file = (path: string, bytes: number, patch: Partial<StudioEngineFile> = {}): StudioEngineFile => ({ repo: "acme/flux", revision: SHA, path, bytes, sha256: "b".repeat(64), ...patch })
const okPlan = (patch: Partial<StudioHfPlan> = {}): StudioHfPlan => ({ ok: true, modelId: "gora-user-x", label: "Flux", diskBytes: 4 * GB, ramBytes: 8 * GB, reasons: [], ...patch })

const q4 = file("flux-Q4_0.gguf", 4 * GB)
const q8 = file("flux-Q8_0.gguf", 8 * GB)
const llm = file("qwen-Q4.gguf", 2 * GB, { repo: "acme/enc" })
const fluxFit = (patch: Partial<StudioHfFit> = {}): StudioHfFit => ({
  fitId: "sdcpp:flux2-klein", engineId: "sdcpp", kind: "image", audioKind: null, family: "flux2-klein", label: "Flux klein", languages: [], voices: [], mode: "files",
  slots: [
    { role: "diffusion-model", required: true, multi: false, groups: [{ quant: "Q4_0", files: [q4] }, { quant: "Q8_0", files: [q8] }], selected: [q4], prefill: [] },
    { role: "llm", required: true, multi: false, groups: [], selected: [], prefill: [llm] },
    { role: "vae", required: false, multi: false, groups: [], selected: [], prefill: [] },
  ],
  verified: true, warnings: [], engineInstalled: true, plan: okPlan(), ...patch,
})
const preview = (patch: Partial<StudioHfPreview> = {}): StudioHfPreview => ({
  repo: "acme/flux", author: "acme", name: "flux", url: "https://huggingface.co/acme/flux", requestedRevision: null, revision: SHA, subdir: null, focusFile: null,
  license: "apache-2.0", licenseName: "Apache 2.0", commercialOk: true, gated: "no", private: false, needsToken: false, tokenSet: false, pipelineTag: "text-to-image", library: "gguf",
  totalBytes: 12 * GB, fileCount: 2, truncated: false,
  files: [
    { path: q4.path, bytes: q4.bytes, sha256: "b".repeat(64), lfs: true, quant: "Q4_0", roles: ["diffusion-model"] },
    { path: q8.path, bytes: q8.bytes, sha256: "b".repeat(64), lfs: true, quant: "Q8_0", roles: ["diffusion-model"] },
  ],
  fits: [fluxFit()], refusals: [], host, ...patch,
})

let dom: ReturnType<typeof mountHost>
const q = (selector: string) => dom.host.querySelector(selector) as HTMLElement | null
const qa = (selector: string) => Array.from(dom.host.querySelectorAll(selector)) as HTMLElement[]
const calls = (name: string) => api.calls.filter(([n]) => n === name).map(([, input]) => input)
const flush = () => act(async () => { await Promise.resolve() })
beforeEach(() => {
  dom = mountHost()
  api.calls = []; api.installFail = null; api.token = { set: false, tail: null }; api.opened = []
  api.inspect = async () => preview(); api.plan = async () => okPlan({ diskBytes: 8 * GB })
  api.invalidate.mockReset(); api.toastError.mockReset(); api.toastSuccess.mockReset()
  ;(window as unknown as { desktopApi: unknown }).desktopApi = { openExternal: async (url: string) => { api.opened.push(url) } }
})
afterEach(() => { dom.unmount(); document.body.innerHTML = "" })

const open = async (props: { engineId?: string; overview?: StudioEnginesOverview } = {}, link = "acme/flux") => {
  await dom.render(<StudioHfAdd overview={props.overview ?? overview()} engineId={props.engineId} />)
  await typeInto(q("[data-studio-hf-link]") as HTMLInputElement, link)
  await click(q("[data-studio-hf-inspect]"))
}

describe("model helpers", () => {
  it("preselects the server's files and the catalogue's known-good companions, and sends every role with the pinned files only", () => {
    const fit = fluxFit()
    const selection = initialSelection(fit)
    expect(selection["diffusion-model"]).toEqual([q4])
    expect(selection.llm).toEqual([llm])
    expect(selection.vae).toEqual([])
    const input = installInput(preview(), fit, "acme/flux", selection)
    expect(input.roles).toEqual({
      "diffusion-model": [{ repo: "acme/flux", revision: SHA, path: "flux-Q4_0.gguf" }],
      llm: [{ repo: "acme/enc", revision: SHA, path: "qwen-Q4.gguf" }],
      vae: [],
    })
    expect(input.revision).toBe(SHA)
    expect("label" in input).toBe(false)
    expect(installInput(preview(), fit, "acme/flux", selection, "  Мой Flux ").label).toBe("Мой Flux")
  })

  it("a whole-repo model sends no roles; missing required slots are named; the licence is conservative", () => {
    expect(installInput(preview(), fluxFit({ mode: "speaches-pull" }), "x", {}).roles).toEqual({})
    expect(missingSlots(fluxFit(), { "diffusion-model": [q4] }).map((slot) => slot.role)).toEqual(["llm"])
    expect(missingSlots(fluxFit({ mode: "speaches-pull" }), {})).toEqual([])
    expect(licenseOf({ commercialOk: true })).toBe("commercial")
    expect(licenseOf({ commercialOk: false })).toBe("personal")
    expect(licenseOf({ commercialOk: null })).toBe("unknown")
  })

  it("companion candidates are the files named for the role, else any weights file; reasons translate with params", () => {
    const p = preview({ files: [{ path: "a.gguf", bytes: 1, sha256: null, lfs: false, quant: null, roles: ["vae"] }, { path: "readme.md", bytes: 1, sha256: null, lfs: false, quant: null, roles: [] }] })
    expect(companionCandidates(p, "vae").map((f) => f.path)).toEqual(["a.gguf"])
    expect(companionCandidates(p, "llm").map((f) => f.path)).toEqual(["a.gguf"])
    const t: Translate = (key, params) => (key === "studioEngines.preflight.noDisk" ? "нет места" : key === "studioHf.missingRole" ? `нет ${params?.role}` : key)
    expect(reasonText(t, { key: "studio.engines.preflight.noDisk", params: {} })).toBe("нет места")
    expect(reasonText(t, { key: "studioHf.missingRole", params: { role: "vae" } })).toBe("нет vae")
    expect(reasonText(t, { key: "studioHf.unknown", params: {} })).toBe("studioHf.unknown")
  })
})

describe("StudioHfAdd: inspect and preview", () => {
  it("shows the repo, author, licence, size, files and the engine fit, and downloads nothing", async () => {
    await open()
    expect(calls("inspect")).toEqual([{ url: "acme/flux", purpose: "model" }])
    expect(q("[data-studio-hf-name]")?.textContent).toContain("flux")
    expect(q("[data-studio-hf-license]")?.textContent).toContain("в коммерческих проектах")
    expect(q("[data-studio-hf-total]")?.textContent).toBe("12.0 ГБ · файлов: 2")
    expect(q("[data-studio-hf-files]")?.textContent).toContain("flux-Q8_0.gguf")
    expect(q("[data-studio-hf-fit-line]")?.textContent).toContain("flux2-klein")
    expect(q("[data-studio-hf-verified]")?.textContent).toBe("рецепт проверен")
    expect(calls("hfInstall")).toEqual([])
    expect(q("[data-studio-hf-download]")?.textContent).toContain("Скачать (4.0 ГБ)")
  })

  it("an unknown licence shows a badge and a personal-use note; a non-commercial one says «только для личного использования»", async () => {
    api.inspect = async () => preview({ commercialOk: null, license: null, licenseName: null })
    await open()
    expect(q("[data-studio-hf-license]")?.getAttribute("data-studio-hf-license")).toBe("unknown")
    expect(q("[data-studio-hf-license]")?.textContent).toBe("лицензия неизвестна")
    expect(q("[data-studio-hf-license-note]")).not.toBeNull()
    api.inspect = async () => preview({ commercialOk: false })
    await click(q("[data-studio-hf-inspect]"))
    expect(q("[data-studio-hf-license]")?.textContent).toContain("только для личного использования")
  })

  it("a link the server refuses shows its message; the paste button reads the clipboard", async () => {
    api.inspect = async () => { throw new Error("Not a Hugging Face link") }
    await open({}, "https://example.com/x")
    expect(q("[data-studio-hf-inspect-error]")?.textContent).toContain("Not a Hugging Face link")
    api.inspect = async () => preview()
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText: async () => " https://huggingface.co/acme/flux " } })
    await click(q("[data-studio-hf-paste]"))
    await flush()
    expect(calls("inspect").at(-1)).toEqual({ url: "https://huggingface.co/acme/flux", purpose: "model" })
    expect(q("[data-studio-hf-preview]")).not.toBeNull()
  })

  it("no fit: «не поддерживается движками Gora» with the reasons", async () => {
    api.inspect = async () => preview({ fits: [], refusals: [{ key: "studioHf.refuse.llm", params: { pipeline: "text-generation" } }] })
    await open()
    expect(q("[data-studio-hf-refusal]")?.textContent).toContain("Не поддерживается движками Gora")
    expect(q("[data-studio-hf-refusal]")?.textContent).toContain("text-generation")
    expect(q("[data-studio-hf-download]")).toBeNull()
  })

  it("in one engine's card a repo that fits another engine says so", async () => {
    await open({ engineId: "speaches" })
    expect(q("[data-studio-hf-refusal]")?.textContent).toContain("другому движку")
  })

  it("a gated repo without a token asks for it, with the token field right there", async () => {
    api.inspect = async () => preview({ gated: "manual", needsToken: true, tokenSet: false })
    await open()
    expect(q("[data-studio-hf-gated]")?.textContent).toContain("по заявке")
    expect(q("[data-studio-hf-needs-token]")?.textContent).toContain("Нужен токен Hugging Face и принятие условий на сайте")
    expect(q("[data-studio-hf-needs-token] [data-studio-hf-token-input]")).not.toBeNull()
  })

  it("opens the repo page through the desktop bridge", async () => {
    await open()
    await click(q("[data-studio-hf-open]"))
    expect(api.opened).toEqual(["https://huggingface.co/acme/flux"])
  })
})

describe("StudioHfAdd: choosing files and downloading", () => {
  it("groups files by quantisation; choosing another quant re-checks the plan and the download sends exactly the chosen, pinned files", async () => {
    await open()
    expect(qa('[data-studio-hf-slot="diffusion-model"] [data-studio-hf-quant]').map((n) => n.getAttribute("data-studio-hf-quant"))).toEqual(["Q4_0", "Q8_0"])
    const radios = qa('[data-studio-hf-slot="diffusion-model"] input[type=radio]') as HTMLInputElement[]
    expect(radios.map((r) => r.checked)).toEqual([true, false])
    await click(radios[1])
    expect(calls("plan")).toHaveLength(1)
    expect((calls("plan")[0] as { roles: { "diffusion-model": unknown } }).roles["diffusion-model"]).toEqual([{ repo: "acme/flux", revision: SHA, path: "flux-Q8_0.gguf" }])
    expect(q("[data-studio-hf-plan-disk]")?.textContent).toContain("8.0 ГБ")
    await typeInto(q("[data-studio-hf-label]") as HTMLInputElement, "Мой Flux")
    await click(q("[data-studio-hf-download]"))
    const [input] = calls("hfInstall") as Array<{ engineId: string; fitId: string; url: string; revision: string; label: string; roles: Record<string, unknown[]> }>
    expect(input).toMatchObject({ engineId: "sdcpp", fitId: "sdcpp:flux2-klein", url: "acme/flux", revision: SHA, label: "Мой Flux" })
    expect(input!.roles["diffusion-model"]).toEqual([{ repo: "acme/flux", revision: SHA, path: "flux-Q8_0.gguf" }])
    expect(input!.roles.llm).toEqual([{ repo: "acme/enc", revision: SHA, path: "qwen-Q4.gguf" }])
    expect(input!.roles.vae).toEqual([])
    expect(JSON.stringify(input)).not.toContain("sha256")
  })

  it("the known-good companion is filled in and marked; an optional role can be switched off", async () => {
    await open()
    expect(q('[data-studio-hf-slot="llm"] [data-studio-hf-prefill]')?.textContent).toContain("acme/enc")
    expect(q('[data-studio-hf-slot="vae"]')?.textContent).toContain("по желанию")
    expect(q('[data-studio-hf-slot="vae"] input[type=radio]:checked')).not.toBeNull()
  })

  it("a companion from another link: inspect with purpose «companion», pick a file, and it goes into the install", async () => {
    await open()
    api.inspect = async () => preview({ repo: "other/vae", files: [{ path: "ae.safetensors", bytes: 300 * 1024 * 1024, sha256: "c".repeat(64), lfs: true, quant: null, roles: ["vae"] }] })
    await click(q('[data-studio-hf-companion-open="vae"]'))
    await typeInto(q('[data-studio-hf-companion="vae"] [data-studio-hf-companion-input]') as HTMLInputElement, "other/vae")
    await click(q('[data-studio-hf-companion="vae"] [data-studio-hf-companion-look]'))
    expect(calls("inspect").at(-1)).toEqual({ url: "other/vae", purpose: "companion" })
    await click(q('[data-studio-hf-companion="vae"] input[type=radio]'))
    await click(q("[data-studio-hf-download]"))
    const [input] = calls("hfInstall") as Array<{ roles: Record<string, unknown[]> }>
    expect(input!.roles.vae).toEqual([{ repo: "other/vae", revision: SHA, path: "ae.safetensors" }])
  })

  it("a missing required file disables «Скачать» and names the role; the plan's reasons show before pressing it", async () => {
    api.inspect = async () => preview({ fits: [fluxFit({ slots: fluxFit().slots.map((slot) => (slot.role === "llm" ? { ...slot, prefill: [] } : slot)), plan: okPlan({ ok: false, reasons: [{ key: "studio.engines.preflight.noDisk", params: {} }] }) })] })
    await open()
    expect((q("[data-studio-hf-download]") as HTMLButtonElement).disabled).toBe(true)
    expect(q("[data-studio-hf-missing]")?.textContent).toContain("Текстовый энкодер (LLM)")
    expect(q("[data-studio-hf-reasons]")?.textContent).toContain("Не хватает места на диске сервера")
  })

  it("an engine that is not installed offers «Установить движок» and cannot download", async () => {
    api.inspect = async () => preview({ fits: [fluxFit({ engineInstalled: false })] })
    await open()
    expect((q("[data-studio-hf-download]") as HTMLButtonElement).disabled).toBe(true)
    expect(q("[data-studio-hf-engine-missing]")?.textContent).toContain("Сначала установите движок")
    await click(q("[data-studio-hf-install-engine]"))
    expect(calls("engineInstall")).toEqual([{ engineId: "sdcpp" }])
  })

  it("a refused install says why; an unauthorised one shows the token text", async () => {
    api.installFail = Object.assign(new Error("The model cannot be added: studioHf.needsToken"), { data: { reason: "unauthorized" } })
    await open()
    await click(q("[data-studio-hf-download]"))
    expect(q("[data-studio-hf-error]")?.textContent).toContain("Нужен токен Hugging Face")
    expect(q("[data-studio-hf-progress]")).toBeNull()
  })

  it("after «Скачать» the progress shows bytes, speed and ETA with a cancel; a cancelled add returns to the preview", async () => {
    const running = (extra: Partial<StudioEnginesOverview["engines"][number]> = {}) => overview({
      engines: [status(), status({ id: "sdcpp", state: "installing", models: [{ id: "gora-user-x", state: "installing", diskBytes: 0, error: null }],
        progress: { phase: "downloading", bytes: 2 * GB, total: 4 * GB, bytesPerSec: 20 * 1024 * 1024, etaSec: 120, modelId: "gora-user-x" }, ...extra })],
    })
    await dom.render(<StudioHfAdd overview={overview()} />)
    await typeInto(q("[data-studio-hf-link]") as HTMLInputElement, "acme/flux")
    await click(q("[data-studio-hf-inspect]"))
    await click(q("[data-studio-hf-download]"))
    await dom.render(<StudioHfAdd overview={running()} />)
    expect(q("[data-studio-hf-progress]")).not.toBeNull()
    expect(q("[data-studio-hf-progress-line]")?.textContent).toContain("2.0 ГБ из 4.0 ГБ")
    expect(q("[role=progressbar]")?.getAttribute("aria-valuenow")).toBe("50")
    await click(q("[data-studio-hf-cancel]"))
    expect(calls("cancel")).toEqual([{ engineId: "sdcpp" }])
    await dom.render(<StudioHfAdd overview={overview()} />)
    expect(q("[data-studio-hf-progress]")).toBeNull()
    expect(q("[data-studio-hf-note]")?.textContent).toContain("отменена")
    expect(q("[data-studio-hf-preview]")).not.toBeNull()
  })

  it("a failed add can be retried or removed; a finished one says it is in the model list", async () => {
    const withModel = (state: "error" | "ready") => overview({ engines: [status(), status({ id: "sdcpp", models: [{ id: "gora-user-x", state, diskBytes: 0, error: state === "error" ? "out of memory" : null }] })] })
    await dom.render(<StudioHfAdd overview={overview()} />)
    await typeInto(q("[data-studio-hf-link]") as HTMLInputElement, "acme/flux")
    await click(q("[data-studio-hf-inspect]"))
    await click(q("[data-studio-hf-download]"))
    await dom.render(<StudioHfAdd overview={withModel("error")} />)
    expect(q("[data-studio-hf-failed]")?.textContent).toContain("out of memory")
    await click(q("[data-studio-hf-retry]"))
    expect(calls("installModel")).toEqual([{ engineId: "sdcpp", modelId: "gora-user-x" }])
    await dom.render(<StudioHfAdd overview={withModel("ready")} />)
    expect(q("[data-studio-hf-done]")?.textContent).toContain("Модель добавлена")
  })
})

describe("token field", () => {
  it("shows only «set» and the last four characters, saves a token and clears it", async () => {
    const { StudioHfToken } = await import("./studio-hf-add")
    await dom.render(<StudioHfToken />)
    expect(q("[data-studio-hf-token-status]")?.getAttribute("data-studio-hf-token-status")).toBe("none")
    const input = q("[data-studio-hf-token-input]") as HTMLInputElement
    expect(input.type).toBe("password")
    await typeInto(input, "short")
    await click(q("[data-studio-hf-token-save]"))
    expect(q("[data-studio-hf-token-error]")).not.toBeNull()
    expect(calls("tokenSet")).toEqual([])
    await typeInto(input, "hf_abcdefghij")
    await click(q("[data-studio-hf-token-save]"))
    expect(calls("tokenSet")).toEqual([{ token: "hf_abcdefghij" }])
    expect(input.value).toBe("")
    api.token = { set: true, tail: "ghij" }
    await dom.render(<StudioHfToken />)
    expect(q("[data-studio-hf-token-status]")?.textContent).toBe("Токен задан (…ghij).")
    expect(dom.host.textContent).not.toContain("hf_abcdefghij")
    await click(q("[data-studio-hf-token-clear]"))
    expect(calls("tokenClear")).toHaveLength(1)
  })
})

describe("user models in the engine card", () => {
  const user = { repo: "acme/flux", revision: SHA, url: "https://huggingface.co/acme/flux", addedAt: 1, fitId: "sdcpp:flux2-klein", mode: "files" as const, speachesId: null, verified: false, warnings: ["studioHf.warn.recipeUntested"], files: [] }
  const card = (state: "ready" | "error") => (
    <StudioEngineCard spec={spec({ models: [modelSpec({ id: "gora-user-x", label: "Flux klein", tier: "experimental", commercialOk: null, user, descriptionKey: "studioEngines.model.user" })] })}
      status={status({ models: [{ id: "gora-user-x", state, diskBytes: GB, error: state === "error" ? "boom" : null }] })} host={host}
      onInstall={() => {}} onCancel={() => {}} onStart={() => {}} onStop={() => {}} onRemove={() => {}} onInstallModel={() => {}} onRemoveModel={(id) => { api.calls.push(["removeModel", id]) }} onSetLimits={() => {}} />
  )
  it("is marked as added from Hugging Face, links to the repo, shows its warnings and can be removed", async () => {
    await dom.render(card("ready"))
    expect(q("[data-studio-user-badge]")?.textContent).toBe("с Hugging Face")
    expect(q("[data-studio-user-model]")?.textContent).toContain("рецепт не проверен")
    expect(q("[data-studio-user-model]")?.textContent).toContain("рецепт запуска не проверен")
    await click(q("[data-studio-user-model-link]"))
    expect(api.opened).toEqual(["https://huggingface.co/acme/flux"])
    await click(q("[data-studio-model-remove]"))
    expect(calls("removeModel")).toEqual(["gora-user-x"])
  })
  it("a failed one can be removed", async () => {
    await dom.render(card("error"))
    await click(q("[data-studio-model-remove]"))
    expect(calls("removeModel")).toEqual(["gora-user-x"])
  })
  it("the card's «Добавить с Hugging Face» toggles the form the panel gives it", async () => {
    let opened = false
    const render = () => dom.render(<StudioEngineCard spec={spec()} status={status()} host={host} onInstall={() => {}} onCancel={() => {}} onStart={() => {}} onStop={() => {}} onRemove={() => {}} onInstallModel={() => {}} onRemoveModel={() => {}} onSetLimits={() => {}}
      hfOpen={opened} onToggleHf={() => { opened = !opened }} hfSlot={<div data-slot-form />} />)
    await render()
    expect(q("[data-slot-form]")).toBeNull()
    await click(q("[data-studio-hf-toggle]"))
    await render()
    expect(q("[data-slot-form]")).not.toBeNull()
  })
})
