import type { CSSProperties, ReactNode } from "react"
import { Check, AlertTriangle } from "../../../../icons/gora"
import { useT } from "../../../../lib/i18n"
import type { DesignBrand } from "../../../../../shared/design"
import type { DesignFinding } from "../../../../../shared/design-findings"
import type { DesignScan } from "../../../../../shared/design-scan"
import { brandPalettes, contrastOfHex, fontStack, onColor, ruleViolations, violationTotal, type BrandPalettes, type Hexes, type ThemeId } from "./brand-model"
import { ScreenMock, SwatchRow } from "./brand-parts"

export interface BrandComponentInfo { key: string; name: string; purpose: string; states: string[] }

function Section({ title, hint, children, testId }: { title: string; hint?: string; children: ReactNode; testId: string }) {
  return (
    <section className="flex min-w-0 flex-col gap-2" data-testid={testId}>
      <div className="flex min-w-0 flex-col gap-0.5 border-b border-foreground/10 pb-1">
        <h3 className="text-heading font-semibold text-foreground">{title}</h3>
        {hint ? <p className="text-meta text-muted-foreground">{hint}</p> : null}
      </div>
      {children}
    </section>
  )
}

/** The brand's components as the brand would draw them, in the states the checks ask for. Built in: no project code runs. */
function ComponentStates({ hexes, fonts }: { hexes: Hexes; fonts: { display: string; body: string } }) {
  const t = useT()
  const on = onColor(hexes.accent)
  const body = fontStack(fonts.body, "body")
  const ring: CSSProperties = { boxShadow: `0 0 0 2px ${hexes.bg}, 0 0 0 4px ${hexes.accent}` }
  const states: Array<{ id: "default" | "hover" | "focus" | "disabled"; button: CSSProperties; input: CSSProperties }> = [
    { id: "default", button: { backgroundColor: hexes.accent, color: on }, input: { borderColor: hexes.border } },
    { id: "hover", button: { backgroundColor: hexes.accent, color: on, filter: "brightness(1.12)" }, input: { borderColor: hexes.muted } },
    { id: "focus", button: { backgroundColor: hexes.accent, color: on, ...ring }, input: { borderColor: hexes.accent, ...ring } },
    { id: "disabled", button: { backgroundColor: hexes.accent, color: on, opacity: 0.4 }, input: { borderColor: hexes.border, opacity: 0.5 } },
  ]
  return (
    <div className="grid min-w-0 grid-cols-2 gap-2 rounded-lg border p-3 sm:grid-cols-4" style={{ backgroundColor: hexes.bg, borderColor: hexes.border, color: hexes.fg, fontFamily: body }} data-testid="brand-component-states">
      {states.map((s) => (
        <div key={s.id} className="flex min-w-0 flex-col gap-2" data-state={s.id}>
          <span className="text-[10.5px]" style={{ color: hexes.muted }}>{t(`structure.designBrand.sample.state.${s.id}`)}</span>
          <span className="inline-flex h-7 w-fit items-center rounded-md px-3 text-[12px] font-medium" style={s.button} data-testid="brand-sample-button">{t("structure.designBrand.sample.button")}</span>
          <span className="flex h-7 items-center rounded-md border px-2 text-[12px]" style={{ ...s.input, backgroundColor: hexes.surface, color: hexes.muted }} data-testid="brand-sample-input">{t("structure.designBrand.sample.input")}</span>
        </div>
      ))}
    </div>
  )
}

/**
 * The sample page of the brand: the palette in both themes, the type and spacing scales, the
 * components in their states (focus and disabled included), one typical screen, and the brand rules with the number of
 * violations the checks (and the code scan, when there is one) found for each.
 */
export function SamplePage({ brand, components, findings, scan, theme }: { brand: DesignBrand; components: readonly BrandComponentInfo[]; findings: readonly DesignFinding[]; scan: DesignScan | null; theme: ThemeId }) {
  const t = useT()
  const palettes = brandPalettes(brand)
  const shown: Hexes | null = palettes ? (theme === "dark" && palettes.dark ? palettes.dark : palettes.light) : null
  const fonts = { display: brand.fonts?.display ?? "", body: brand.fonts?.body ?? "" }
  const rules = ruleViolations(brand.rules, findings, scan)
  const scanned = scan !== null && scan.scannedAt > 0
  const display = fontStack(fonts.display, "display")
  const body = fontStack(fonts.body, "body")
  const units = brand.spacing?.scale ?? []
  return (
    <div className="flex min-w-0 flex-col gap-6" data-testid="brand-sample">
      {palettes && shown ? (
        <Section title={t("structure.designBrand.sample.palette")} testId="brand-sample-palette">
          <div className="grid min-w-0 gap-3 md:grid-cols-2">
            <SwatchRow hexes={palettes.light} texts={brand.palette} label={t("structure.designBrand.theme.lightPalette")} testId="brand-sample-light" />
            {palettes.dark ? <SwatchRow hexes={palettes.dark} texts={brand.paletteDark} label={t("structure.designBrand.theme.darkPalette")} testId="brand-sample-dark" /> : <p className="self-end text-meta text-muted-foreground">{t("structure.designBrand.brand.noDark")}</p>}
          </div>
          <PaletteContrast palettes={palettes} />
        </Section>
      ) : null}

      {brand.typeScale.length > 0 ? (
        <Section title={t("structure.designBrand.sample.type")} testId="brand-sample-type">
          <ul className="flex min-w-0 flex-col divide-y divide-foreground/[0.08]">
            {brand.typeScale.map((step) => (
              <li key={step.id} className="flex min-w-0 items-baseline gap-3 py-1.5" data-testid="brand-sample-type-step" data-step={step.id}>
                <span className="w-36 flex-shrink-0 font-mono text-meta text-muted-foreground">{step.id} · {step.size}/{step.weight}</span>
                <span className="min-w-0 truncate text-foreground" style={{ fontSize: Math.min(step.size, 40), lineHeight: step.lineHeight, fontWeight: step.weight, fontFamily: step.family === "mono" ? fontStack(undefined, "mono") : step.family === "display" || step.family === "serif" ? display : body }}>
                  {t("structure.designBrand.sample.typeLine")}
                </span>
                {step.use ? <span className="hidden max-w-[30%] flex-shrink-0 truncate text-meta text-muted-foreground md:inline" title={step.use}>{step.use}</span> : null}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      {units.length > 0 || brand.radii.length > 0 ? (
        <Section title={t("structure.designBrand.sample.spacing")} hint={brand.spacing ? t("structure.designBrand.sample.unit", { unit: brand.spacing.unit }) : undefined} testId="brand-sample-spacing">
          {units.length > 0 ? (
            <ul className="flex min-w-0 flex-col gap-1">
              {units.map((px) => (
                <li key={px} className="flex min-w-0 items-center gap-3" data-testid="brand-sample-space">
                  <span className="w-12 flex-shrink-0 text-right font-mono text-meta tabular-nums text-muted-foreground">{px}</span>
                  <span className="h-3 rounded-[3px]" style={{ width: Math.max(Math.min(px, 320), 1), backgroundColor: shown?.accent ?? "currentColor", opacity: 0.85 }} />
                </li>
              ))}
            </ul>
          ) : null}
          {brand.radii.length > 0 ? (
            <ul className="flex flex-wrap gap-3 pt-1" data-testid="brand-sample-radii">
              {brand.radii.map((r) => (
                <li key={r.id} className="flex flex-col items-center gap-1">
                  <span className="h-10 w-10 border-2" style={{ borderRadius: Math.min(r.px, 20), borderColor: shown?.accent ?? "currentColor" }} />
                  <span className="font-mono text-[10.5px] text-muted-foreground">{r.id} · {r.px}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </Section>
      ) : null}

      {shown ? (
        <Section title={t("structure.designBrand.sample.components")} hint={t("structure.designBrand.sample.componentsHint")} testId="brand-sample-components">
          <ComponentStates hexes={shown} fonts={fonts} />
          {components.length > 0 ? (
            <ul className="flex min-w-0 flex-col" data-testid="brand-sample-own-components">
              {components.map((c) => {
                const missing = ["focus", "disabled"].filter((s) => !c.states.includes(s))
                return (
                  <li key={c.key} className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1 text-body hover:bg-foreground/[0.04]" data-testid="brand-sample-component" data-key={c.key}>
                    <span className="min-w-0 flex-1 truncate text-foreground" title={c.purpose}>{c.name}</span>
                    <span className="flex min-w-0 flex-shrink-0 flex-wrap justify-end gap-1">
                      {c.states.map((s) => <span key={s} className="rounded-full bg-foreground/[0.06] px-1.5 text-[10.5px] leading-5 text-muted-foreground">{s}</span>)}
                    </span>
                    {missing.length > 0 ? <span className="flex-shrink-0 text-amber-600 dark:text-amber-400" title={t("structure.design.componentMissing", { list: missing.join(", ") })}><AlertTriangle className="h-3.5 w-3.5" /></span> : null}
                  </li>
                )
              })}
            </ul>
          ) : null}
        </Section>
      ) : null}

      {shown ? (
        <Section title={t("structure.designBrand.sample.screen")} testId="brand-sample-screen">
          <ScreenMock hexes={shown} fonts={fonts} className="max-w-xl" />
        </Section>
      ) : null}

      {brand.rules.length > 0 || (brand.directionRules?.length ?? 0) > 0 || brand.prohibitions.length > 0 ? (
        <Section title={t("structure.designBrand.sample.rules")} hint={scanned ? t("structure.designBrand.sample.rulesScan") : t("structure.designBrand.sample.rulesNoScan")} testId="brand-sample-rules">
          {rules.length > 0 ? (
            <ul className="flex min-w-0 flex-col" data-testid="brand-sample-rule-list">
              {rules.map((r) => {
                const total = violationTotal(r)
                return (
                  <li key={r.id} className="flex min-w-0 items-start gap-2 rounded-md px-2 py-1 text-body hover:bg-foreground/[0.04]" data-testid="brand-sample-rule" data-rule={r.id} data-violations={total ?? ""}>
                    <span className="min-w-0 flex-1 break-words text-foreground">{r.text}</span>
                    <span className="flex flex-shrink-0 items-baseline gap-1.5 text-meta" data-testid="brand-sample-rule-count">
                      {total === null ? (
                        <span className="text-muted-foreground" title={t("structure.designBrand.sample.noCheckHint")}>{t("structure.designBrand.sample.noCheck")}</span>
                      ) : (
                        <>
                          <span className={total > 0 ? "font-medium tabular-nums text-amber-600 dark:text-amber-400" : "tabular-nums text-muted-foreground"}>{t("structure.designBrand.sample.violations", { count: total })}</span>
                          <span className="text-muted-foreground" title={t("structure.designBrand.sample.sources")}>
                            {t("structure.designBrand.sample.fromChecks", { count: r.fromChecks ?? 0 })}
                            {r.fromScan !== null ? ` · ${t("structure.designBrand.sample.fromScan", { count: r.fromScan })}` : ""}
                          </span>
                        </>
                      )}
                    </span>
                  </li>
                )
              })}
            </ul>
          ) : null}
          {(brand.directionRules?.length ?? 0) > 0 ? (
            <ul className="flex min-w-0 flex-col gap-1 px-2" data-testid="brand-sample-direction-rules">
              {brand.directionRules!.map((rule, i) => (
                <li key={i} className="flex min-w-0 items-start gap-1.5 text-body text-foreground"><Check className="mt-1 h-3 w-3 flex-shrink-0 text-muted-foreground" /><span className="min-w-0 break-words">{rule}</span></li>
              ))}
            </ul>
          ) : null}
          {brand.prohibitions.length > 0 ? (
            <div className="flex min-w-0 flex-col gap-1 px-2" data-testid="brand-sample-prohibitions">
              <span className="text-meta font-medium text-muted-foreground">{t("structure.designBrand.sample.prohibitions")}</span>
              <ul className="flex flex-col gap-0.5">{brand.prohibitions.map((p, i) => <li key={i} className="break-words text-body text-foreground">{p}</li>)}</ul>
            </div>
          ) : null}
        </Section>
      ) : null}
    </div>
  )
}

/** The text-on-background contrast of both themes: the number the brand check asks to be at least 4.5. */
function PaletteContrast({ palettes }: { palettes: BrandPalettes }) {
  const t = useT()
  const themes = [["light", palettes.light], ...(palettes.dark ? [["dark", palettes.dark] as const] : [])] as const
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-meta text-muted-foreground" data-testid="brand-sample-contrast">
      {themes.map(([id, hexes]) => {
        const ratio = contrastOfHex(hexes.fg, hexes.bg)
        return (
          <li key={id} className="flex items-center gap-1" data-theme-id={id} data-ratio={ratio.toFixed(1)}>
            {ratio >= 4.5 ? <Check className="h-3 w-3" /> : <AlertTriangle className="h-3 w-3 text-amber-600 dark:text-amber-400" />}
            {t("structure.designBrand.sample.contrast", { theme: t(`structure.designBrand.theme.${id}Palette`).toLowerCase(), ratio: ratio.toFixed(1) })}
          </li>
        )
      })}
    </ul>
  )
}
