/**
 * The pieces every wizard and installer screen is made of: one heading, one question, rules instead of cards, one
 * primary button. Plain and large on purpose (the approved mockup 2026-12-03): nobody should have to wonder what to do.
 */
import { forwardRef, useState, type ButtonHTMLAttributes, type HTMLAttributes, type InputHTMLAttributes, type ReactNode } from "react"
import { AnimatePresence, motion } from "motion/react"
import { cn } from "../../lib/utils"
import { GORA_DURATION, transitionOf } from "../../lib/gora-motion"
import { WIcon, type WIconName } from "./wizard-icons"

export function H1({ children, icon, tone, id }: { children: ReactNode; icon?: WIconName; tone?: "bad" | "good" | "warn"; id?: string }) {
  return (
    <h1 id={id} className={cn("mb-2.5 font-serif text-[30px] font-medium leading-[1.17] tracking-[-0.012em]", icon ? "flex items-start gap-[11px]" : "text-balance")}>
      {icon && <WIcon name={icon} className={cn("mt-1 h-[27px] w-[27px]", tone === "bad" ? "text-negative" : tone === "warn" ? "text-warning" : "text-primary dark:text-[#8aa3ff]")} />}
      <span>{children}</span>
    </h1>
  )
}

export function Sub({ children }: { children: ReactNode }) {
  return <p className="mb-[22px] text-[15.5px] leading-normal text-ink-secondary text-pretty">{children}</p>
}

/** What to do right now, after an error: the one sentence that must not be missed. */
export function TodoNow({ children }: { children: ReactNode }) {
  return <p className="-mt-3 mb-[22px] text-[15.5px] font-semibold leading-normal text-pretty">{children}</p>
}

export function Under({ children, className, ...rest }: HTMLAttributes<HTMLParagraphElement>) {
  return <p className={cn("mt-3 text-[13.5px] leading-normal text-muted-foreground text-pretty", className)} {...rest}>{children}</p>
}

export const Plain = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement>>(function Plain({ className, type = "button", ...rest }, ref) {
  return <button ref={ref} type={type} className={cn("rounded-[3px] text-ink-secondary underline decoration-hairline-strong underline-offset-[3px] transition-colors hover:text-primary hover:decoration-current dark:hover:text-[#8aa3ff]", className)} {...rest} />
})

export const Primary = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { icon?: WIconName | null; busy?: boolean }>(function Primary({ className, icon = "go", busy, children, type = "button", disabled, ...rest }, ref) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled}
      className={cn(
        "group flex h-12 w-full items-center justify-center gap-2 rounded-[10px] bg-primary text-base font-semibold text-primary-foreground transition-[background-color,transform,opacity] hover:bg-primary/90 active:scale-[.985] disabled:pointer-events-none disabled:bg-primary/50 disabled:text-white",
        className,
      )}
      {...rest}
    >
      {busy && <span className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-current border-r-transparent" aria-hidden />}
      {children}
      {icon && !busy && <WIcon name={icon} className="transition-transform group-hover:translate-x-[3px]" />}
    </button>
  )
})

export const Second = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { icon?: WIconName }>(function Second({ className, icon, children, type = "button", ...rest }, ref) {
  return (
    <button ref={ref} type={type} className={cn("flex h-10 items-center justify-center gap-2 rounded-lg border border-hairline-strong px-3.5 text-[14.5px] font-semibold transition-colors hover:border-primary hover:bg-primary/5 dark:hover:border-[#8aa3ff]", className)} {...rest}>
      {children}
      {icon && <WIcon name={icon} className="h-[17px] w-[17px] text-muted-foreground" />}
    </button>
  )
})

export const TextInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { small?: boolean }>(function TextInput({ className, small, ...rest }, ref) {
  return (
    <input
      ref={ref}
      className={cn(
        "w-full rounded-lg border border-hairline-strong bg-background px-[13px] text-foreground outline-none transition-[border-color,box-shadow] placeholder:text-muted-foreground/70 focus:border-primary focus:shadow-[0_0_0_3px_hsl(var(--primary)/0.2)] dark:focus:border-[#8aa3ff] dark:focus:shadow-[0_0_0_3px_rgba(110,140,255,0.32)] aria-[invalid=true]:border-negative aria-[invalid=true]:shadow-none",
        small ? "h-[38px] text-[14.5px]" : "h-[46px] text-base",
        className,
      )}
      {...rest}
    />
  )
})

/** A labelled field. `error` replaces the hint and turns the border red; `hint` is the grey line under it. */
export function Field({ label, hint, error, after, children, className }: { label: string; hint?: ReactNode; error?: ReactNode; /** Under the error line (a way out of the error). */ after?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={cn("mb-4 block", className)} data-invalid={error ? "true" : undefined}>
      <span className="mb-1.5 block text-sm font-semibold">{label}</span>
      {children}
      {error ? <small role="alert" className="mt-1.5 block text-[13.5px] font-medium text-negative text-pretty">{error}</small> : hint ? <small className="mt-1.5 block text-[13px] text-muted-foreground text-pretty">{hint}</small> : null}
      {after}
    </label>
  )
}

export interface ChoiceDef<T extends string> { value: T; title: string; desc: ReactNode; muted?: string; tag?: string; disabled?: boolean }

/** A radio group drawn as rules, not cards: the whole row is the target, the choice is the filled ring. */
export function Choices<T extends string>({ label, value, onChange, options }: { label: string; value: T | null; onChange: (value: T) => void; options: ChoiceDef<T>[] }) {
  return (
    <div role="radiogroup" aria-label={label} className="mb-[18px] border-t border-hairline">
      {options.map((option) => {
        const on = option.value === value && !option.disabled
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={on}
            aria-disabled={option.disabled || undefined}
            disabled={option.disabled}
            data-choice={option.value}
            onClick={() => onChange(option.value)}
            className={cn(
              "grid w-full grid-cols-[20px_1fr] gap-x-[13px] gap-y-px border-b border-hairline py-3.5 pb-[15px] pl-2.5 pr-3 text-left transition-colors hover:bg-primary/[0.03] dark:hover:bg-[#6e8cff]/[0.05] disabled:pointer-events-none",
              on && "bg-primary/5 hover:bg-primary/5 dark:bg-[#6e8cff]/[0.09] dark:hover:bg-[#6e8cff]/[0.09]",
            )}
          >
            <span className={cn("row-span-2 mt-[3px] grid h-[18px] w-[18px] place-items-center rounded-full border-[1.5px] transition-colors", on ? "border-primary dark:border-[#8aa3ff]" : "border-hairline-strong")}>
              <motion.span className="h-2 w-2 rounded-full bg-primary dark:bg-[#8aa3ff]" initial={false} animate={{ scale: on ? 1 : 0 }} transition={transitionOf(GORA_DURATION.fast)} />
            </span>
            <b className={cn("flex items-baseline gap-[9px] text-base font-semibold", option.disabled && "text-muted-foreground/60")}>
              {option.title}
              {option.tag && <em className={cn("text-[12.5px] font-semibold not-italic", option.disabled ? "text-muted-foreground" : "text-primary dark:text-[#8aa3ff]")}>{option.tag}</em>}
            </b>
            <span className={cn("text-sm leading-[1.45] text-ink-secondary text-pretty", option.disabled && "text-muted-foreground/60")}>
              {option.desc}
              {option.muted && <> <span className="text-muted-foreground">{option.muted}</span></>}
            </span>
          </button>
        )
      })}
    </div>
  )
}

/** «Подробнее»: a quiet disclosure for everything an ordinary person does not need. */
export function More({ title, children, defaultOpen = false }: { title: string; children: ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div className="mt-4">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="inline-flex items-center gap-1 text-[13.5px] text-muted-foreground transition-colors hover:text-foreground">
        <WIcon name="chev" className={cn("h-3.5 w-3.5 transition-transform", open && "rotate-90")} />
        {title}
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div key="body" className="overflow-hidden text-[13.5px] text-ink-secondary" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} transition={transitionOf(GORA_DURATION.base)}>
            <div className="space-y-2.5 pt-2.5">{children}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

/** A numbered how-to: big grey numerals, one bold line and a sentence each. */
export function How({ children }: { children: ReactNode }) {
  return <ol className="mb-[18px] list-none border-t border-hairline">{children}</ol>
}
export function HowItem({ n, title, children }: { n: number; title: string; children?: ReactNode }) {
  return (
    <li className="grid grid-cols-[22px_1fr] gap-3 border-b border-hairline py-[13px] [@media(max-height:760px)]:py-[9px]">
      <span className="font-serif text-[17px] font-medium leading-[1.3] text-muted-foreground">{n}</span>
      <div>
        <b className="block text-[15px] font-semibold">{title}</b>
        {children}
      </div>
    </li>
  )
}

/** A calm list of notes with an icon each (what to expect, what to do later). */
export function Calm({ items, className }: { items: { icon: WIconName; title: string; body: string; /** Not shown in a narrow window, where the room goes to the live log. */ narrowHidden?: boolean }[]; className?: string }) {
  return (
    <ul className={cn("list-none border-t border-hairline", className)}>
      {items.map((item) => (
        <li key={item.title} className={cn("grid grid-cols-[22px_1fr] gap-2.5 border-b border-hairline py-2.5 text-sm text-ink-secondary text-pretty [@media(max-height:760px)]:py-2", item.narrowHidden && "max-[860px]:hidden")}>
          <WIcon name={item.icon} className="mt-px h-[18px] w-[18px] text-muted-foreground" />
          <div><b className="block text-[14.5px] font-semibold text-foreground">{item.title}</b>{item.body}</div>
        </li>
      ))}
    </ul>
  )
}

export function Wait({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-12 items-center gap-[9px] text-[14.5px] text-muted-foreground" role="status">
      <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" aria-hidden />
      {children}
    </div>
  )
}

export type RowState = "wait" | "ok" | "warn" | "bad"

/** One line of a check: the verdict first, the fact after. */
export function CheckRow({ label, verdict, fact, state, index = 0, summary, wide }: { label: string; verdict?: string; fact?: string; state: RowState; index?: number; /** One sentence across the whole row (the summary of what is fine). */ summary?: boolean; /** A wider label column for long names (the local check). */ wide?: boolean }) {
  return (
    <motion.div
      layout="position"
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ ...transitionOf(GORA_DURATION.base), delay: Math.min(index, 8) * 0.04 }}
      className={cn("grid items-center gap-2.5 border-b border-hairline px-0.5 py-2.5 text-[14.5px] max-[480px]:grid-cols-[22px_1fr]", wide ? "grid-cols-[22px_210px_1fr]" : "grid-cols-[22px_150px_1fr]", summary && "grid-cols-[22px_1fr] text-muted-foreground")}
      data-row-state={state}
    >
      <span className={cn("grid h-[18px] w-[18px] place-items-center", state === "bad" ? "text-negative" : state === "warn" ? "text-warning" : "text-ink-secondary")}>
        {state === "wait" ? <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-muted-foreground/40 border-r-transparent" aria-hidden />
          : <WIcon name={state === "ok" ? "check" : "alert"} className="h-[17px] w-[17px]" />}
      </span>
      <b className={cn("font-medium", (state === "wait" || summary) && "font-normal text-muted-foreground", state === "bad" && "text-negative")}>{label}</b>
      {summary ? null : (
        <span className={cn("text-foreground transition-opacity duration-200 max-[480px]:col-start-2", state === "wait" ? "opacity-0" : "opacity-100", state === "bad" && "text-negative")}>
          {verdict}{fact ? <> <span className="text-muted-foreground">· {fact}</span></> : null}
        </span>
      )}
    </motion.div>
  )
}
