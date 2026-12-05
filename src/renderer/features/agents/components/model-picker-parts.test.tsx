import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, it } from "vitest"
import { OptionRow, PickerDot, PickerTrigger } from "./model-picker-parts"

it("renders provider and model as plain labels with a chevron and reasoning as a quiet chip", () => {
  const provider = renderToStaticMarkup(<PickerTrigger label="Claude" />)
  expect(provider).toContain(">Claude</span>")
  expect(provider.match(/<svg/g)).toHaveLength(1)
  expect(provider).toContain("text-foreground")

  const reasoning = renderToStaticMarkup(<PickerTrigger label="Глубоко" quiet leading={<i data-icon="brain" />} />)
  expect(reasoning).toContain("text-muted-foreground")
  expect(reasoning).toContain("data-icon=\"brain\"")
  expect(reasoning).not.toContain("<svg")

  // Icon-first: the level is in the tooltip and for screen readers only.
  const compact = renderToStaticMarkup(<PickerTrigger label="Высокий" quiet iconOnly leading={<i data-icon="brain" />} title="Размышления: Высокий" />)
  expect(compact).toContain("<span class=\"sr-only\">Высокий</span>")
  expect(compact).toContain("title=\"Размышления: Высокий\"")

  const dot = renderToStaticMarkup(<PickerDot />)
  expect(dot).toContain("aria-hidden=\"true\"")
  expect(dot).toContain("text-muted-foreground")
  expect(dot).toContain(">·</span>")
  // A running turn locks the controls (document chat passes disabled).
  expect(renderToStaticMarkup(<PickerTrigger label="Claude" disabled />)).toContain("disabled=\"\"")
})

it("marks only the current option and shows its second line and hint", () => {
  const current = renderToStaticMarkup(<OptionRow label="GPT-6 Luna" detail="gpt-6-luna" selected />)
  expect(current).toContain(">GPT-6 Luna</span>")
  expect(current).toContain(">gpt-6-luna</span>")
  expect(current).toContain("<svg")

  const other = renderToStaticMarkup(<OptionRow label="Codex" hint="Продолжить" />)
  expect(other).toContain(">Продолжить</span>")
  expect(other).not.toContain("<svg")
})
