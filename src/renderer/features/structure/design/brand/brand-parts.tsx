import type { CSSProperties } from "react"
import { Moon, Sun } from "../../../../icons/gora"
import { useT } from "../../../../lib/i18n"
import { cn } from "../../../../lib/utils"
import type { DesignPalette } from "../../../../../shared/design"
import { fontStack, onColor, SWATCH_NAMES, type Hexes, type ThemeId } from "./brand-model"

/**
 * The built-in templates the brand views draw from data: swatches, a fonts specimen and a typical screen. They know no
 * project code; everything they show comes from the direction or the brand, so a new direction needs no new component.
 */

/** Light / dark switch of the samples (the owner's pick, not the app's theme). */
export function ThemeToggle({ value, onChange }: { value: ThemeId; onChange: (theme: ThemeId) => void }) {
  const t = useT()
  return (
    <div role="group" aria-label={t("structure.designBrand.theme.label")} className="flex items-center gap-0.5 rounded-md bg-foreground/[0.05] p-0.5" data-testid="brand-theme-toggle">
      {(["light", "dark"] as const).map((id) => {
        const Icon = id === "light" ? Sun : Moon
        const on = value === id
        return (
          <button
            key={id}
            type="button"
            aria-pressed={on}
            data-theme-id={id}
            onClick={() => onChange(id)}
            className={cn("flex h-6 items-center gap-1 rounded px-2 text-meta transition-colors", on ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}
          >
            <Icon className="h-3.5 w-3.5" />
            {t(`structure.designBrand.theme.${id}`)}
          </button>
        )
      })}
    </div>
  )
}

/** The six colours of a theme in a row: a swatch each, its name under it when there is room. */
export function SwatchRow({ hexes, texts, label, size = "md", testId }: { hexes: Hexes; texts?: DesignPalette; label?: string; size?: "sm" | "md"; testId?: string }) {
  const t = useT()
  return (
    <div className="flex min-w-0 flex-col gap-1" data-testid={testId}>
      {label ? <span className="text-meta text-muted-foreground">{label}</span> : null}
      <div className="flex min-w-0 gap-1">
        {SWATCH_NAMES.map((name) => (
          <div key={name} className="flex min-w-0 flex-1 flex-col gap-0.5" title={`${t(`structure.designBrand.swatch.${name}`)} · ${texts?.[name] ?? hexes[name]}`}>
            <span
              className={cn("block w-full rounded-md border border-foreground/10", size === "sm" ? "h-6" : "h-9")}
              style={{ backgroundColor: hexes[name] }}
              data-swatch={name}
              data-hex={hexes[name]}
            />
            {size === "md" ? <span className="truncate text-[10.5px] leading-tight text-muted-foreground">{t(`structure.designBrand.swatch.${name}`)}</span> : null}
          </div>
        ))}
      </div>
    </div>
  )
}

/** The fonts of a direction set in themselves: the display face large, the body face in a line, the mono one if there is one. */
export function FontSpecimen({ fonts, color, background }: { fonts: { display: string; body: string; mono?: string }; color?: string; background?: string }) {
  const t = useT()
  const style: CSSProperties = { color, backgroundColor: background }
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-md border border-foreground/10 p-2.5" style={style} data-testid="brand-fonts">
      <div className="flex min-w-0 items-baseline gap-2">
        <span className="text-[28px] leading-none" style={{ fontFamily: fontStack(fonts.display, "display") }}>Aa</span>
        <span className="min-w-0 truncate text-body" style={{ fontFamily: fontStack(fonts.display, "display") }}>{fonts.display}</span>
        <span className="ml-auto flex-shrink-0 text-[10.5px] opacity-60">{t("structure.designBrand.fonts.display")}</span>
      </div>
      <div className="flex min-w-0 items-baseline gap-2">
        <span className="min-w-0 truncate text-body" style={{ fontFamily: fontStack(fonts.body, "body") }}>{fonts.body}</span>
        <span className="ml-auto flex-shrink-0 text-[10.5px] opacity-60">{t("structure.designBrand.fonts.body")}</span>
      </div>
      {fonts.mono ? (
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="min-w-0 truncate text-meta" style={{ fontFamily: fontStack(fonts.mono, "mono") }}>{fonts.mono}</span>
          <span className="ml-auto flex-shrink-0 text-[10.5px] opacity-60">{t("structure.designBrand.fonts.mono")}</span>
        </div>
      ) : null}
    </div>
  )
}

/**
 * One typical screen drawn from a palette and two fonts: a top bar with a mark and links, a heading, a text block, two cards, a
 * short list and the primary and secondary buttons. No project code: only the colours and the faces decide how it looks.
 */
export function ScreenMock({ hexes, fonts, className }: { hexes: Hexes; fonts: { display: string; body: string }; className?: string }) {
  const t = useT()
  const display = fontStack(fonts.display, "display")
  const body = fontStack(fonts.body, "body")
  const on = onColor(hexes.accent)
  const bar = (w: string, o = 0.18): CSSProperties => ({ width: w, height: 5, borderRadius: 3, backgroundColor: hexes.fg, opacity: o })
  return (
    <div className={cn("flex w-full flex-col overflow-hidden rounded-lg border", className)} style={{ backgroundColor: hexes.bg, color: hexes.fg, borderColor: hexes.border, fontFamily: body }} data-testid="brand-screen-mock" aria-label={t("structure.designBrand.mock.label")} role="img">
      <div className="flex items-center gap-2 border-b px-3 py-2" style={{ borderColor: hexes.border, backgroundColor: hexes.surface }}>
        <span className="h-3 w-3 rounded-[4px]" style={{ backgroundColor: hexes.accent }} />
        <span className="text-[11px] font-semibold" style={{ fontFamily: display }}>{t("structure.designBrand.mock.app")}</span>
        <span className="ml-3 flex gap-2.5 text-[10px]" style={{ color: hexes.muted }}>
          <span style={{ color: hexes.fg }}>{t("structure.designBrand.mock.nav1")}</span><span>{t("structure.designBrand.mock.nav2")}</span><span>{t("structure.designBrand.mock.nav3")}</span>
        </span>
      </div>
      <div className="flex flex-col gap-2.5 p-3">
        <div className="flex flex-col gap-1">
          <span className="text-[17px] font-semibold leading-tight" style={{ fontFamily: display }}>{t("structure.designBrand.mock.title")}</span>
          <span className="text-[11px] leading-snug" style={{ color: hexes.muted }}>{t("structure.designBrand.mock.lead")}</span>
        </div>
        <div className="grid grid-cols-2 gap-2">
          {[0, 1].map((i) => (
            <div key={i} className="flex flex-col gap-1.5 rounded-md border p-2" style={{ borderColor: hexes.border, backgroundColor: hexes.surface }}>
              <span className="text-[10px]" style={{ color: hexes.muted }}>{t(i === 0 ? "structure.designBrand.mock.stat1" : "structure.designBrand.mock.stat2")}</span>
              <span className="text-[15px] font-semibold leading-none" style={{ fontFamily: display, color: i === 0 ? hexes.accent : hexes.fg }}>{i === 0 ? "24" : "7"}</span>
              <span style={bar(i === 0 ? "70%" : "45%")} />
            </div>
          ))}
        </div>
        <div className="flex flex-col rounded-md border" style={{ borderColor: hexes.border }}>
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex items-center gap-2 px-2 py-1.5" style={{ borderTop: i ? `1px solid ${hexes.border}` : undefined }}>
              <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: i === 0 ? hexes.accent : hexes.border }} />
              <span style={bar(["56%", "40%", "48%"][i]!, 0.22)} />
              <span className="ml-auto text-[10px]" style={{ color: hexes.muted, fontFamily: body }}>{t("structure.designBrand.mock.status")}</span>
            </div>
          ))}
        </div>
        <div className="flex gap-2">
          <span className="rounded-md px-2.5 py-1 text-[11px] font-medium" style={{ backgroundColor: hexes.accent, color: on }}>{t("structure.designBrand.mock.primary")}</span>
          <span className="rounded-md border px-2.5 py-1 text-[11px]" style={{ borderColor: hexes.border, color: hexes.fg }}>{t("structure.designBrand.mock.secondary")}</span>
        </div>
      </div>
    </div>
  )
}
