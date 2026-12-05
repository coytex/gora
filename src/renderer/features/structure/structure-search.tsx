import { useEffect, useRef, useState } from "react"
import { Search, X } from "../../icons/gora"
import { useT } from "../../lib/i18n"
import { cn } from "../../lib/utils"

/**
 * The search of the views: an icon until it is needed. A click, Cmd/Ctrl+F or any text in it opens a short field; the
 * field folds back into the icon when it is empty and loses focus. The words typed stay in the views, so the icon
 * shows as pressed while a search narrows them.
 */
export function StructureSearch({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const shown = open || value !== ""
  useEffect(() => {
    if (open) input.current?.focus()
  }, [open])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "f") return
      // only while this tab is on screen
      const tab = document.querySelector<HTMLElement>("[data-testid=structure-tab]")
      if (!tab || tab.offsetParent === null) return
      event.preventDefault()
      setOpen(true)
      input.current?.focus()
      input.current?.select()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])
  if (!shown) {
    return (
      <button type="button" className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground" onClick={() => setOpen(true)} title={t("structure.filters.search")} aria-label={t("structure.filters.search")} data-testid="structure-search-open">
        <Search className="h-3.5 w-3.5" />
      </button>
    )
  }
  return (
    <label className="relative flex w-[220px] min-w-[120px] max-w-full flex-shrink items-center" data-testid="structure-search-box">
      <Search className="pointer-events-none absolute left-2 h-3.5 w-3.5 text-muted-foreground" />
      <input
        ref={input}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Escape") { onChange(""); setOpen(false) } }}
        onBlur={() => { if (value === "") setOpen(false) }}
        placeholder={t("structure.filters.search")}
        aria-label={t("structure.filters.search")}
        className={cn("h-7 w-full min-w-0 rounded-md bg-foreground/[0.05] pl-7 pr-7 text-body text-foreground outline-none placeholder:text-muted-foreground focus:bg-foreground/[0.08]")}
        data-testid="structure-search"
      />
      {value ? (
        <button type="button" className="absolute right-1.5 flex h-4 w-4 items-center justify-center rounded-full text-muted-foreground hover:text-foreground" onMouseDown={(event) => event.preventDefault()} onClick={() => { onChange(""); input.current?.focus() }} aria-label={t("structure.state.clearSearch")} title={t("structure.state.clearSearch")} data-testid="structure-search-clear">
          <X className="h-3 w-3" />
        </button>
      ) : null}
    </label>
  )
}
