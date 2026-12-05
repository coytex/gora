// @vitest-environment jsdom
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { Provider, createStore } from "jotai"
import { afterEach, describe, expect, it, vi } from "vitest"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let secrets: Array<{ name: string; last4: string; scope: "project" | "global" }> = []
let ready = true
vi.mock("../../../lib/trpc", () => ({ trpc: {}, trpcClient: {} }))
vi.mock("../../secrets/use-secrets", () => ({
  useSecretMeta: (name: string) => ({ meta: secrets.find(s => s.name === name) ?? null, ready }),
}))

import { RenderFileMentions, extractTextMentions, hasFileMentions } from "./render-file-mentions"
import { SecretCapturedNotice, capturedSecrets } from "../ui/secret-captured-notice"

let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
  secrets = []
  ready = true
})
async function render(node: React.ReactNode) {
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(<Provider store={createStore()}>{node}</Provider>))
}

describe("secret chips in text", () => {
  it("renders {{secret:NAME}} as a chip with the tail from the secrets list", async () => {
    secrets = [{ name: "OPENROUTER_API_KEY", last4: "9f8e", scope: "project" }]
    await render(<RenderFileMentions text="use {{secret:OPENROUTER_API_KEY}} now" />)
    const chip = document.querySelector("[data-secret-chip]")!
    expect(chip.getAttribute("data-secret-chip")).toBe("OPENROUTER_API_KEY")
    expect(chip.textContent).toBe("OPENROUTER_API_KEY••••9f8e")
    expect(chip.getAttribute("title")).toContain("Значение скрыто")
    expect(document.body.textContent).toContain("use ")
    expect(document.body.textContent).not.toContain("{{secret")
  })

  it("renders the editor form @[secret:NAME] the same way", async () => {
    secrets = [{ name: "GITHUB_TOKEN", last4: "hJ6a", scope: "global" }]
    await render(<RenderFileMentions text="@[secret:GITHUB_TOKEN]" />)
    expect(document.querySelector("[data-secret-chip]")!.textContent).toContain("••••hJ6a")
  })

  it("marks a secret that is no longer in the list as deleted; no tail", async () => {
    await render(<RenderFileMentions text="{{secret:OLD_KEY}}" />)
    const chip = document.querySelector("[data-secret-chip]")!
    expect(chip.getAttribute("data-secret-state")).toBe("deleted")
    expect(chip.textContent).toBe("OLD_KEYудалён")
  })

  it("shows only the name while the list has not loaded", async () => {
    ready = false
    await render(<RenderFileMentions text="{{secret:SOME_KEY}}" />)
    const chip = document.querySelector("[data-secret-chip]")!
    expect(chip.getAttribute("data-secret-state")).toBe("ok")
    expect(chip.textContent).toBe("SOME_KEY")
  })

  it("leaves a malformed token as plain text", async () => {
    await render(<RenderFileMentions text="{{secret:lowercase}} @[secret:bad name]" />)
    expect(document.querySelector("[data-secret-chip]")).toBeNull()
    expect(document.body.textContent).toContain("{{secret:lowercase}}")
  })

  it("is found by hasFileMentions and stays inline in owner text (not moved into a block)", () => {
    expect(hasFileMentions("a {{secret:API_KEY}}")).toBe(true)
    expect(hasFileMentions("a @[secret:API_KEY]")).toBe(true)
    const { textMentions, cleanedText } = extractTextMentions("a {{secret:API_KEY}}")
    expect(textMentions).toEqual([])
    expect(cleanedText).toBe("a {{secret:API_KEY}}")
  })
})

describe("captured notice", () => {
  const parts = [{ type: "text" }, { type: "data-secret-captured", data: { names: [{ name: "ANTHROPIC_API_KEY", scope: "project", last4: "Hf1a" }] } }]

  it("reads names from data-secret-captured parts", () => {
    expect(capturedSecrets(parts)).toEqual([{ name: "ANTHROPIC_API_KEY", scope: "project", last4: "Hf1a" }])
    expect(capturedSecrets(undefined)).toEqual([])
    expect(capturedSecrets([{ type: "data-secret-captured", data: { names: "x" } }])).toEqual([])
  })

  it("renders a system line that says the agent did not see the key", async () => {
    await render(<SecretCapturedNotice parts={parts} />)
    const line = document.querySelector("[data-secret-captured]")!
    expect(line.textContent).toContain("Агент его не видел")
    expect(line.textContent).toContain("этот проект")
  })

  it("renders nothing without the part", async () => {
    await render(<SecretCapturedNotice parts={[{ type: "text" }]} />)
    expect(document.querySelector("[data-secret-captured]")).toBeNull()
  })
})
