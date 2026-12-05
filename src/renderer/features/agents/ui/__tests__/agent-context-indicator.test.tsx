// @vitest-environment jsdom
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, expect, it } from "vitest"
import { TooltipProvider } from "../../../../components/ui/tooltip"
import { AgentContextIndicator, CONTEXT_SHOWN_FROM } from "../agent-context-indicator"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

async function render(inputTokens: number) {
  root = createRoot(document.body.appendChild(document.createElement("div")))
  const tokenData = { totalInputTokens: inputTokens, totalOutputTokens: 0, totalCostUsd: 0, messageCount: 1, contextWindow: 100_000 }
  await act(async () => root!.render(<TooltipProvider><AgentContextIndicator tokenData={tokenData} /></TooltipProvider>))
}

it("shows no ring while the context is roomy (the unlabeled «6 %» was noise next to the model)", async () => {
  await render(6_000)
  expect(document.body.textContent).toBe("")
})

it("shows the ring once the window starts to fill", async () => {
  await render(CONTEXT_SHOWN_FROM * 1000 + 1000)
  expect(document.body.textContent).toContain("51")
})

it("an unknown window shows the size and no percent", async () => {
  root = createRoot(document.body.appendChild(document.createElement("div")))
  const tokenData = { totalInputTokens: 312_100, totalOutputTokens: 0, totalCostUsd: 0, messageCount: 1, contextWindow: null, estimated: true }
  await act(async () => root!.render(<TooltipProvider><AgentContextIndicator tokenData={tokenData} /></TooltipProvider>))
  expect(document.body.textContent).toContain("≈")
  expect(document.body.textContent).not.toContain("%")
})
