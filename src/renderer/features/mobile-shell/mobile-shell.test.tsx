// @vitest-environment jsdom
import { Provider } from "jotai"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { appStore } from "../../lib/jotai-store"
import { dashboardSectionAtom, desktopViewAtom, mainSidebarFoldedAtom, rootViewAtom, selectedAgentChatIdAtom } from "../agents/atoms"
import { modulesConfigAtom } from "../modules/modules-state"
import { ContentHost, MobileChrome } from "./mobile-shell"
import { mobileDrawerOpenAtom, useSidebarFold } from "./state"
import { initialSnapshot } from "./phone/phone-model"
import { phoneNav, resetPhoneNav } from "./phone/phone-nav"
import { refreshViewportClass } from "./viewport"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock("../../lib/i18n", () => ({ useT: () => (key: string) => key }))
// The agents pill and the Чаты list read the project queries: not under test here
vi.mock("../work-projects/use-work-projects-data", () => ({ useWorkProjectsData: () => ({ projects: [], isLoading: false, error: false, refetch: () => {}, chatsByProject: new Map() }) }))
// The project area loads its header lazily and its panels pull in tRPC (git, terminal, preview): this file tests the shell, so the header is a stand-in
vi.mock("./phone/areas/project/project-frame", async () => {
  const { createElement: h } = await import("react")
  const { phoneNav } = await import("./phone/phone-nav")
  const SEGMENTS = ["chat", "tasks", "preview", "changes", "project"]
  return {
    ProjectFrame: ({ entry }: { entry: { segment: string } }) => h("header", null,
      h("button", { className: "gora-pj-x", onClick: () => phoneNav.close() }),
      ...SEGMENTS.map((segment) => h("button", { key: segment, className: "gora-pj-seg", "data-segment": segment, ...(entry.segment === segment ? { "data-active": "" } : {}), onClick: () => phoneNav.setSegment(segment as never) }, entry.segment === segment ? h("span", null, segment) : null))),
  }
})
vi.mock("./phone/use-phone-agents", () => ({ usePhoneAgents: () => ({ running: 2, waiting: 1, rows: [] }) }))

let root: Root
let host: HTMLDivElement
const setWidth = (width: number) => { Object.defineProperty(window, "innerWidth", { value: width, configurable: true, writable: true }); refreshViewportClass() }
beforeEach(() => {
  window.history.replaceState(null, "", "/")
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host)
  appStore.set(rootViewAtom, "dashboard"); appStore.set(dashboardSectionAtom, "chat"); appStore.set(desktopViewAtom, null)
  appStore.set(mobileDrawerOpenAtom, false); appStore.set(mainSidebarFoldedAtom, false)
  appStore.set(modulesConfigAtom, null as never)
  resetPhoneNav(initialSnapshot("home"))
})
afterEach(() => { act(() => root.unmount()); host.remove(); setWidth(1024); delete (window as { desktopApi?: unknown }).desktopApi; delete (window as { goraWeb?: unknown }).goraWeb })
const mount = (node: React.ReactNode) => act(async () => root.render(<Provider store={appStore}>{node}</Provider>))
const tab = (id: string) => host.querySelector<HTMLButtonElement>(`.gora-pb-tab[data-tab="${id}"]`)

describe("the phone gate", () => {
  it("is on under 768px, off for tablet and desktop", async () => {
    for (const [width, expected] of [[390, true], [767, true], [768, false], [1000, false], [1280, false]] as const) {
      setWidth(width)
      await mount(<MobileChrome />)
      expect(!!host.querySelector(".gora-pb"), `width ${width}`).toBe(expected)
    }
  })

  it("draws nothing on a desktop window and only the drawer backdrop on a tablet", async () => {
    setWidth(1280)
    await mount(<MobileChrome />)
    expect(host.innerHTML).toBe("")
    setWidth(800)
    await mount(<MobileChrome />)
    expect(host.querySelector(".gora-pb")).toBeNull()
    expect(host.querySelector(".gora-pill")).toBeNull()
    expect(host.querySelector(".gora-m-backdrop")).not.toBeNull()
  })

  it("never activates inside the Electron app, even in a 390px window; the web shim does not count as Electron", async () => {
    ;(window as { desktopApi?: unknown }).desktopApi = {}
    setWidth(390)
    expect(document.documentElement.dataset.viewport).toBe("tablet")
    await mount(<MobileChrome />)
    expect(host.querySelector(".gora-pb")).toBeNull()
    ;(window as { goraWeb?: unknown }).goraWeb = { web: true }
    setWidth(400)
    expect(document.documentElement.dataset.viewport).toBe("phone")
    await mount(<MobileChrome />)
    expect(host.querySelector(".gora-pb")).not.toBeNull()
  })
})

describe("phone chrome", () => {
  it("is four icon tabs, the name only under the active one, and the agents pill with the running count", async () => {
    setWidth(390)
    await mount(<MobileChrome />)
    expect(Array.from(host.querySelectorAll(".gora-pb-tab")).map((el) => el.getAttribute("data-tab"))).toEqual(["home", "chats", "spaces", "services"])
    expect(host.querySelectorAll(".gora-pb-tab[data-active]").length).toBe(1)
    expect(tab("home")?.hasAttribute("data-active")).toBe(true)
    expect(host.querySelector(".gora-pill")?.textContent).toContain("2")
  })

  it("a tap moves between tabs and the bar follows the stack", async () => {
    setWidth(390)
    await mount(<MobileChrome />)
    await act(async () => tab("services")!.click())
    expect(tab("services")?.hasAttribute("data-active")).toBe(true)
    await act(async () => { phoneNav.openProject("p1", { chatId: "c1" }) })
    // a project is a workspace: no bar, no pill
    expect(host.querySelector(".gora-pb")).toBeNull()
    expect(host.querySelector(".gora-pill")).toBeNull()
  })

  it("the pill opens the agents sheet, and Back closes it", async () => {
    setWidth(390)
    await mount(<MobileChrome />)
    await act(async () => host.querySelector<HTMLButtonElement>(".gora-pill")!.click())
    await act(async () => { await new Promise<void>((r) => setTimeout(r, 20)) })
    expect(document.querySelector("[data-phone-sheet]")).not.toBeNull()
    await act(async () => { window.history.back(); await new Promise<void>((r) => setTimeout(r, 30)) })
    expect(document.querySelector("[data-phone-sheet]")).toBeNull()
  })
})

describe("ContentHost", () => {
  it("passes the content through off phone", async () => {
    setWidth(1280)
    await mount(<ContentHost><i id="legacy" /></ContentHost>)
    expect(host.querySelector("[data-phone-stage]")).toBeNull()
    expect(host.querySelector("#legacy")).not.toBeNull()
  })

  it("on a phone keeps the content mounted but hidden under a tab screen, and shows it for a chat", async () => {
    setWidth(390)
    await mount(<ContentHost><i id="legacy" /></ContentHost>)
    const wrap = () => host.querySelector<HTMLElement>(".gora-phone-legacy")!
    expect(host.querySelector("#legacy")).not.toBeNull()
    expect(wrap().hidden).toBe(true)
    await act(async () => { phoneNav.openHubChat() })
    expect(wrap().hidden).toBe(false)
    expect(appStore.get(dashboardSectionAtom)).toBe("chat")
    await act(async () => { phoneNav.openSection("files") })
    expect(appStore.get(dashboardSectionAtom)).toBe("files")
    expect(wrap().hidden).toBe(false)
  })

  it("a legacy view that moves itself becomes a step on the stack", async () => {
    setWidth(390)
    await mount(<ContentHost><i id="legacy" /></ContentHost>)
    await act(async () => { appStore.set(dashboardSectionAtom, "memory") })
    expect(phoneNav.top()).toMatchObject({ kind: "section", section: "memory" })
    expect(host.querySelector<HTMLElement>(".gora-phone-legacy")!.hidden).toBe(false)
  })

  it("the project header has ✕ and five segments whose taps change the segment", async () => {
    setWidth(390)
    appStore.set(selectedAgentChatIdAtom, null)
    await mount(<ContentHost><i id="legacy" /></ContentHost>)
    await act(async () => { phoneNav.push({ kind: "project", tab: "chats", projectId: "p1", chatId: "c1", segment: "chat", sub: null }) })
    for (let i = 0; i < 40 && !host.querySelector(".gora-pj-seg"); i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 25)) })
    const segs = Array.from(host.querySelectorAll(".gora-pj-seg")).map((el) => el.getAttribute("data-segment"))
    expect(segs).toEqual(["chat", "tasks", "preview", "changes", "project"])
    expect(host.querySelector(".gora-pj-x")).not.toBeNull()
    await act(async () => host.querySelector<HTMLButtonElement>('.gora-pj-seg[data-segment="preview"]')!.click())
    expect(phoneNav.top()).toMatchObject({ segment: "preview" })
    expect(host.querySelector<HTMLElement>(".gora-phone-legacy")!.hidden).toBe(true)
    expect(host.querySelector(".gora-pj-seg[data-active] span")).not.toBeNull()
  })
})

describe("useSidebarFold", () => {
  function Probe() {
    const fold = useSidebarFold()
    return <button id="probe" data-folded={String(fold.folded)} data-unfold={String(fold.showUnfold)} onClick={fold.toggle} />
  }
  const probe = () => host.querySelector<HTMLButtonElement>("#probe")!

  it("desktop: the persisted fold decides and the button flips it", async () => {
    setWidth(1280)
    await mount(<Probe />)
    expect(probe().dataset.folded).toBe("false")
    await act(async () => probe().click())
    expect(appStore.get(mainSidebarFoldedAtom)).toBe(true)
    expect(probe().dataset.unfold).toBe("true")
  })

  it("tablet: always the rail, the button opens the drawer and the fold atom stays untouched", async () => {
    setWidth(900)
    await mount(<Probe />)
    expect(probe().dataset.folded).toBe("true")
    expect(probe().dataset.unfold).toBe("true")
    await act(async () => probe().click())
    expect(appStore.get(mobileDrawerOpenAtom)).toBe(true)
    expect(probe().dataset.folded).toBe("false")
    expect(appStore.get(mainSidebarFoldedAtom)).toBe(false)
  })

  it("phone: no sidebar, so no menu button either", async () => {
    setWidth(390)
    await mount(<Probe />)
    expect(probe().dataset.folded).toBe("false")
    expect(probe().dataset.unfold).toBe("false")
  })
})

describe("phone CSS is scoped to the phone gate", () => {
  it("every phone shell rule hangs on html[data-viewport=phone] or on a class only the phone shell renders", async () => {
    const { readFileSync } = await import("node:fs")
    const dir = `${__dirname}/phone`
    const own = /^\.(gora-ps|gora-pm|gora-pb|gora-pill|gora-pj|gora-phone)/
    for (const file of ["phone-tokens.css", "phone-shell.css", "phone-sheets.css"]) {
      const css = readFileSync(`${dir}/${file}`, "utf8").replace(/\/\*[\s\S]*?\*\//g, "")
      const selectors = css.split("\n").map((l) => l.trim()).filter((l) => l && /\{/.test(l) && !l.startsWith("@") && !l.startsWith("}") && !l.startsWith("--"))
      const loose = selectors.filter((l) => !l.startsWith("html") && !own.test(l))
      expect(loose, file).toEqual([])
    }
  })

  it("pending browser access rows stay one line with 44px targets, scoped to the phone", async () => {
    const { readFileSync } = await import("node:fs")
    const css = readFileSync(`${__dirname}/mobile.css`, "utf8")
    const rules = css.split("\n").filter((l) => l.includes(".gora-req-"))
    expect(rules.length).toBeGreaterThan(0)
    expect(rules.every((l) => l.startsWith("html[data-viewport=\"phone\"]"))).toBe(true)
    expect(rules.find((l) => l.includes("button:not"))).toMatch(/width: 44px; height: 44px/)
  })
})
