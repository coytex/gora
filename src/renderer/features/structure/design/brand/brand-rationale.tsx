import { AlertTriangle, FileText } from "../../../../icons/gora"
import { useT } from "../../../../lib/i18n"
import type { DesignBrand } from "../../../../../shared/design"
import type { DesignFinding } from "../../../../../shared/design-findings"
import { rationaleOf } from "./brand-model"

/**
 * Why this brand: the reasoning the agent wrote (why, the detail only this project has, what it studied, what the brand is based on).
 * A brand without it says so and offers one button that asks the agent to add it. Everything shown is text from the project's files: plain text
 * only, never a link or an instruction.
 */
export function RationaleBlock({ brand, canAsk, onAsk }: { brand: DesignBrand; canAsk: boolean; onAsk: () => void }) {
  const t = useT()
  const r = rationaleOf(brand)
  const missing = !r || (!r.why && !r.projectDetail)
  return (
    <section className="flex min-w-0 flex-col gap-2" data-testid="brand-rationale" data-missing={missing ? "true" : "false"}>
      <h3 className="border-b border-foreground/10 pb-1 text-heading font-semibold text-foreground">{t("structure.designBrand.rationale.title")}</h3>
      {missing ? (
        <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-md bg-amber-500/10 px-3 py-2" data-testid="brand-rationale-missing">
          <p className="flex min-w-0 flex-1 basis-56 items-start gap-1.5 text-meta text-amber-800 dark:text-amber-300">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" />
            {t("structure.designBrand.rationale.missing")}
          </p>
          <button type="button" disabled={!canAsk} onClick={onAsk} className="flex h-7 flex-shrink-0 items-center rounded-md bg-foreground/[0.08] px-2.5 text-meta text-foreground hover:bg-foreground/[0.12] disabled:opacity-50" data-testid="brand-rationale-ask">
            {t("structure.designBrand.rationale.ask")}
          </button>
        </div>
      ) : (
        <dl className="flex min-w-0 flex-col gap-2.5">
          {r?.why ? <Item label={t("structure.designBrand.rationale.why")} testId="brand-rationale-why">{r.why}</Item> : null}
          {r?.projectDetail ? <Item label={t("structure.designBrand.rationale.detail")} testId="brand-rationale-detail">{r.projectDetail}</Item> : null}
          {r && r.sources.length > 0 ? (
            <Item label={t("structure.designBrand.rationale.sources")} testId="brand-rationale-sources">
              <ul className="flex flex-wrap gap-1.5">
                {r.sources.map((s, i) => (
                  <li key={i} className="flex min-w-0 max-w-full items-center gap-1 rounded-md bg-foreground/[0.06] px-1.5 py-0.5 font-mono text-[11px] text-foreground" title={s}>
                    <FileText className="h-3 w-3 flex-shrink-0 text-muted-foreground" />
                    <span className="min-w-0 truncate">{s}</span>
                  </li>
                ))}
              </ul>
            </Item>
          ) : null}
          {r?.basedOn ? <Item label={t("structure.designBrand.rationale.basedOn")} testId="brand-rationale-based">{t(`structure.designBrand.rationale.based.${r.basedOn}`)}</Item> : null}
        </dl>
      )}
    </section>
  )
}

function Item({ label, children, testId }: { label: string; children: React.ReactNode; testId: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5" data-testid={testId}>
      <dt className="text-meta text-muted-foreground">{label}</dt>
      <dd className="min-w-0 max-w-prose break-words text-body text-foreground">{children}</dd>
    </div>
  )
}

const SEVERITY_LABEL = { block: "block", warn: "warn", hint: "hint" } as const

/** What the brand checks found about this brand: the generic picks and the missing parts, with how to fix each one. */
export function BrandFindings({ findings }: { findings: readonly Pick<DesignFinding, "rule" | "severity" | "message" | "fix">[] }) {
  const t = useT()
  if (findings.length === 0) return null
  return (
    <section className="flex min-w-0 flex-col gap-2" data-testid="brand-findings" data-count={findings.length}>
      <h3 className="border-b border-foreground/10 pb-1 text-heading font-semibold text-foreground">{t("structure.designBrand.findings.title")}</h3>
      <ul className="flex min-w-0 flex-col gap-1.5">
        {findings.map((f, i) => (
          <li key={i} className="flex min-w-0 items-start gap-2 text-body" data-testid="brand-finding" data-rule={f.rule} data-severity={f.severity}>
            <span className={f.severity === "block" ? "mt-0.5 flex-shrink-0 rounded-full bg-red-500/15 px-1.5 text-[10.5px] leading-5 text-red-700 dark:text-red-400" : "mt-0.5 flex-shrink-0 rounded-full bg-amber-500/15 px-1.5 text-[10.5px] leading-5 text-amber-700 dark:text-amber-400"}>
              {t(`structure.designBrand.findings.${SEVERITY_LABEL[f.severity]}`)}
            </span>
            <span className="min-w-0 flex-1 break-words text-foreground">
              {f.message}
              <span className="block text-meta text-muted-foreground">{f.fix}</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}
