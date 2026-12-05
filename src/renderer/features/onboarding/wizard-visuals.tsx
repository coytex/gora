/**
 * What the right column of the wizard shows beside a question: a small picture of where Gora lives, a sample hosting
 * email with the lines to copy, a sample order page, the plan of what happens next. Drawn in the app's own tokens;
 * the numbers on them (memory, disk) come from the same table the installer checks against.
 */
import type { ReactNode } from "react"
import { motion, useReducedMotion } from "motion/react"
import { cn } from "../../lib/utils"
import { useT } from "../../lib/i18n"
import { SPEC_TIERS } from "../../../shared/server-installer"
import { WIcon, type WIconName } from "./wizard-icons"
import { useWizardFocus } from "./wizard-focus"

export function Node({ icon, label, sub, tone }: { icon: WIconName; label: string; sub?: string; tone?: "gora" | "later" }) {
  return (
    <div className={cn("w-[148px] text-center text-[13.5px] font-medium leading-[1.3] max-[1090px]:w-[124px]", tone === "later" ? "text-muted-foreground" : "text-foreground")} data-node={tone ?? "plain"}>
      <div className={cn("mx-auto mb-[9px] grid h-[60px] w-[60px] place-items-center rounded-full border-[1.5px] transition-all", tone === "gora" ? "border-primary bg-primary text-primary-foreground" : tone === "later" ? "border-dashed border-hairline-strong bg-background text-muted-foreground/70" : "border-hairline-strong bg-background text-ink-secondary")}>
        <WIcon name={icon} className="h-[25px] w-[25px]" />
      </div>
      {label}
      {sub && <small className={cn("mt-px block text-balance text-[12.5px] font-normal", tone === "gora" ? "text-primary dark:text-[#8aa3ff]" : "text-muted-foreground")}>{sub}</small>}
    </div>
  )
}

/** The dotted line between two nodes; `on` makes the dashes walk. */
export function Wire({ on }: { on?: boolean }) {
  const reduced = useReducedMotion() === true
  return (
    <motion.div
      aria-hidden
      className="mt-[30px] h-[1.5px] max-w-[52px] flex-1 [--wire-on:hsl(var(--primary))] [--wire:#d4d4d8] dark:[--wire-on:#8aa3ff] dark:[--wire:#474c54]"
      style={{ backgroundImage: `linear-gradient(90deg, var(${on ? "--wire-on" : "--wire"}) 55%, transparent 0)`, backgroundSize: "9px 1.5px" }}
      animate={on && !reduced ? { backgroundPositionX: ["0px", "9px"] } : undefined}
      transition={{ duration: 0.9, ease: "linear", repeat: Infinity }}
    />
  )
}

export function Dia({ children, caption }: { children: ReactNode; caption?: string }) {
  return (
    <div>
      <div className="flex items-start justify-center">{children}</div>
      {caption && <p className="mt-5 text-center text-sm text-ink-secondary text-balance">{caption}</p>}
    </div>
  )
}

/** Where Gora will live: this computer, a rented server, a second computer. */
export function WhereDiagram({ where, team }: { where: "local" | "rent" | "own"; team: boolean }) {
  const t = useT()
  const third = <Node icon={team ? "users" : "phone"} label={team ? t("onboarding.where.phoneTeam") : t("onboarding.where.phone")} sub={team ? t("onboarding.where.phoneTeamJoins") : t("onboarding.where.phoneJoins")} />
  if (where === "local") {
    return <Dia caption={t("onboarding.where.capLocal")}><Node icon="laptop" label={t("onboarding.where.thisComputer")} sub={t("onboarding.where.hereGoraWorks")} tone="gora" /></Dia>
  }
  if (where === "own") {
    return (
      <Dia caption={t("onboarding.where.capOwn")}>
        <Node icon="laptop" label={t("onboarding.where.thisComputer")} sub={t("onboarding.where.mayBeOff")} /><Wire on />
        <Node icon="box" label={t("onboarding.where.secondComputer")} sub={t("onboarding.where.hereGoraWorks")} tone="gora" /><Wire on />{third}
      </Dia>
    )
  }
  return (
    <Dia caption={t("onboarding.where.capRent")}>
      <Node icon="laptop" label={t("onboarding.where.thisComputer")} sub={t("onboarding.where.mayBeOff")} /><Wire on />
      <Node icon="cloud" label={t("onboarding.where.server")} sub={t("onboarding.where.hereGoraWorks")} tone="gora" /><Wire on />{third}
    </Dia>
  )
}

export function PeopleVisual({ team }: { team: boolean }) {
  const t = useT()
  return team ? (
    <Dia caption={t("onboarding.mode.teamCap")}>
      <Node icon="user" label={t("onboarding.mode.nodeYou")} sub={t("onboarding.mode.nodeOwner")} /><Wire on />
      <Node icon="spark" label="Gora" sub={t("onboarding.mode.nodeHelpers")} tone="gora" /><Wire on />
      <Node icon="users" label={t("onboarding.mode.nodeColleagues")} sub={t("onboarding.mode.nodeColleaguesSub")} />
    </Dia>
  ) : (
    <Dia caption={t("onboarding.mode.soloCap")}>
      <Node icon="user" label={t("onboarding.mode.nodeYou")} /><Wire on />
      <Node icon="spark" label="Gora" sub={t("onboarding.mode.nodeHelpers")} tone="gora" />
    </Dia>
  )
}

export function JoinDiagram() {
  const t = useT()
  return (
    <Dia>
      <Node icon="laptop" label={t("onboarding.join.nodeComputer")} sub={t("onboarding.join.nodeWillJoin")} /><Wire on />
      <Node icon="cloud" label={t("onboarding.join.nodeServer")} sub={t("onboarding.join.nodeRunning")} tone="gora" />
    </Dia>
  )
}

export function ChangedDiagram() {
  const t = useT()
  return (
    <Dia caption={t("serverInstaller.art.changedCap")}>
      <Node icon="laptop" label={t("onboarding.where.thisComputer")} /><Wire />
      <Node icon="alert" label={t("serverInstaller.art.changedWho")} sub={t("serverInstaller.art.changedWhere")} tone="later" />
    </Dia>
  )
}

export function DoneDiagram() {
  const t = useT()
  return (
    <Dia>
      <Node icon="laptop" label={t("onboarding.where.thisComputer")} sub={t("serverInstaller.art.doneComputer")} /><Wire on />
      <Node icon="cloud" label={t("serverInstaller.art.doneServer")} sub={t("onboarding.where.hereGoraWorks")} tone="gora" /><Wire />
      <Node icon="phone" label={t("serverInstaller.art.donePhone")} sub={t("serverInstaller.art.donePhoneSub")} tone="later" />
    </Dia>
  )
}

function Lead({ children }: { children: ReactNode }) {
  return <p className="mb-3 text-[13px] text-muted-foreground">{children}</p>
}

function Doc({ icon, title, children }: { icon: WIconName; title: string; children: ReactNode }) {
  return (
    <div className="rounded-lg border border-hairline-strong bg-background text-sm text-ink-secondary">
      <h4 className="flex items-center gap-2 border-b border-hairline px-4 py-2.5 text-[13px] font-medium text-muted-foreground"><WIcon name={icon} className="h-4 w-4" />{title}</h4>
      <div className="px-4 pb-3.5 pt-3">{children}</div>
    </div>
  )
}

/** The sample hosting email; the line matching the focused field of the form is highlighted. */
export function Letter() {
  const t = useT()
  const focus = useWizardFocus()
  const row = (k: string, label: string, value: string, note: string, quiet?: boolean) => (
    <div key={k} data-k={k} data-hl={focus === k ? "true" : undefined} className={cn("-mx-2 grid grid-cols-[76px_1fr_auto] items-center gap-2.5 rounded-md px-2 py-1.5 transition-colors", focus === k && "bg-primary/5")}>
      <span>{label}</span>
      <span className="font-mono text-[13.5px] text-foreground">{value}</span>
      <i className={cn("text-[13px] font-medium not-italic", quiet ? "font-normal text-muted-foreground" : "text-primary dark:text-[#8aa3ff]")}>{note}</i>
    </div>
  )
  return (
    <div>
      <Lead>{t("serverInstaller.art.mailLead")}</Lead>
      <Doc icon="mail" title={t("serverInstaller.art.mailDoc")}>
        <p className="mb-2">{t("serverInstaller.art.mailReady")}</p>
        {row("host", t("serverInstaller.art.ip"), "203.0.113.10", t("serverInstaller.art.arrowAddress"))}
        {row("user", t("serverInstaller.art.login"), "root", t("serverInstaller.art.noInput"), true)}
        {row("pass", t("serverInstaller.art.password"), "x7Kp-29fQ-mTz4", t("serverInstaller.art.arrowPassword"))}
      </Doc>
    </div>
  )
}

export function planOf(team: boolean): { memGb: number; diskGb: number } {
  const tier = SPEC_TIERS.find((candidate) => candidate.id === (team ? "team" : "solo"))!
  return { memGb: tier.ramGb, diskGb: tier.diskGb }
}

/** The sample order page: which three things to pick. */
export function OrderPage({ team }: { team: boolean }) {
  const t = useT()
  const plan = planOf(team)
  const memTiers = team ? [4, 8, 16, 32] : [2, 4, 8, 16]
  const diskTiers = team ? [80, 160, 320] : [40, 80, 160]
  const note = <i className="text-[12.5px] font-medium not-italic text-primary dark:text-[#8aa3ff]">{t("serverInstaller.art.notLess")}</i>
  const chips = (values: number[], on: number) => (
    <div className="flex flex-wrap items-center gap-1.5">
      {values.map((value) => (
        <u key={value} className={cn("rounded-md border px-2 py-[3px] text-[12.5px] no-underline", value === on ? "border-primary bg-primary/5 font-semibold text-primary dark:border-[#8aa3ff] dark:text-[#8aa3ff]" : "border-hairline text-muted-foreground/70")}>{t("serverInstaller.common.gb", { n: value })}</u>
      ))}
      {note}
    </div>
  )
  return (
    <div>
      <Lead>{t("serverInstaller.art.orderLead")}</Lead>
      <Doc icon="cart" title={t("serverInstaller.art.orderDoc")}>
        <div className="grid grid-cols-[76px_1fr] items-center gap-x-2.5 gap-y-2 text-[13px]">
          <span className="text-muted-foreground">{t("serverInstaller.art.system")}</span>
          <div className="flex flex-wrap gap-1.5">{["Ubuntu 24.04", "Debian", "Windows"].map((name) => <u key={name} className={cn("rounded-md border px-[9px] py-[3px] no-underline", name === "Ubuntu 24.04" ? "border-primary bg-primary/5 font-semibold text-primary dark:border-[#8aa3ff] dark:text-[#8aa3ff]" : "border-hairline text-muted-foreground/70")}>{name}</u>)}</div>
          <span className="text-muted-foreground">{t("serverInstaller.art.memory")}</span>
          {chips(memTiers, plan.memGb)}
          <span className="text-muted-foreground">{t("serverInstaller.art.disk")}</span>
          {chips(diskTiers, plan.diskGb)}
          <span className="text-muted-foreground">{t("serverInstaller.art.rest")}</span>
          <span className="text-muted-foreground">{t("serverInstaller.art.restValue")}</span>
          <span className="col-start-2 mt-1 justify-self-start rounded-md bg-hairline px-3.5 py-[5px] text-muted-foreground">{t("serverInstaller.art.order")}</span>
        </div>
      </Doc>
    </div>
  )
}

function Plan({ lead, items }: { lead: string; items: { title: string; sub?: string }[] }) {
  return (
    <div>
      <Lead>{lead}</Lead>
      <ol className="list-none">
        {items.map((item, index) => (
          <li key={item.title} className={cn("grid grid-cols-[26px_1fr] gap-2.5 border-b border-hairline py-[11px] text-[14.5px]", index === 0 && "border-t")}>
            <span className="font-serif text-[17px] font-medium leading-tight text-muted-foreground">{index + 1}</span>
            <div>{item.title}{item.sub && <small className="block text-[13px] text-muted-foreground">{item.sub}</small>}</div>
          </li>
        ))}
      </ol>
    </div>
  )
}

export function NextPlan() {
  const t = useT()
  return <Plan lead={t("serverInstaller.art.planLead")} items={[
    { title: t("serverInstaller.art.plan1"), sub: t("serverInstaller.art.plan1Sub") },
    { title: t("serverInstaller.art.plan2"), sub: t("serverInstaller.art.plan2Sub") },
    { title: t("serverInstaller.art.plan3") },
    { title: t("serverInstaller.art.plan4") },
  ]} />
}

export function FirstRunPlan() {
  const t = useT()
  return <Plan lead={t("onboarding.name.firstRunLead")} items={[
    { title: t("onboarding.name.firstRun1") },
    { title: t("onboarding.name.firstRun2"), sub: t("onboarding.name.firstRun2Sub") },
    { title: t("onboarding.name.firstRun3") },
  ]} />
}

export function OwnerCode() {
  const t = useT()
  return (
    <div>
      <Lead>{t("onboarding.server.ownerCodeLead")}</Lead>
      <Doc icon="gear" title={t("onboarding.server.ownerCodeDoc")}>
        <p className="mb-1.5 text-[13px] text-muted-foreground">{t("onboarding.server.ownerCodeLabel")}</p>
        <div className="font-mono text-xl font-semibold tracking-[0.06em] text-foreground">K7M2-9QXD</div>
        <p className="mt-1.5 text-[13px] text-muted-foreground">{t("onboarding.server.ownerCodeValid")}</p>
      </Doc>
    </div>
  )
}
