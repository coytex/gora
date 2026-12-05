import { useMemo, useState } from "react"
import { toast } from "sonner"
import { Eye, EyeOff, GripVertical, Lock, MoreHorizontal, RotateCcw } from "../../icons/gora"
import { Switch } from "../../components/ui/switch"
import { Button } from "../../components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../../components/ui/dropdown-menu"
import { Tooltip, TooltipContent, TooltipTrigger } from "../../components/ui/tooltip"
import { useConfirm } from "../../components/ui/confirm-dialog"
import { useT } from "../../lib/i18n"
import { trpc } from "../../lib/trpc"
import { MODULES, isModuleOn, moduleOfSection, type ModuleId } from "../../../shared/modules"
import { SettingsGroup, SettingsRow, SettingsSection } from "../settings/settings-layout"
import { useModulesConfig } from "./use-modules-config"
import { RAIL_SECTION_META } from "./rail-sections"
import { MAX_RAIL_GROUPS, addSeparator, editableGroups, layoutOf, moveSection, removeSeparator, toggleHidden } from "./rail-layout"
import "./modules-settings.css"

type DropTarget = { group: number; index: number }

/** «Разделы и модули»: the rail's sections in their order, each with its switch, its place on the rail and, if allowed, «Удалить». */
export function ModulesSettingsPane() {
  const t = useT()
  const confirm = useConfirm()
  const utils = trpc.useUtils()
  const { config, isError, save } = useModulesConfig()
  const removeModule = trpc.modules.remove.useMutation()
  const groups = useMemo(() => editableGroups(config), [config])
  const hidden = config?.rail?.hidden ?? []
  const [dragging, setDragging] = useState<string | null>(null)
  const [drop, setDrop] = useState<DropTarget | null>(null)

  // A server that does not know modules yet (older than this app): say so instead of an empty page.
  if (!config) return isError ? <p className="px-1 py-6 text-sm text-muted-foreground">{t("settings.modules.serverTooOld")}</p> : null

  const saveRail = (next: string[][], nextHidden: readonly string[] = hidden) => void save({ rail: layoutOf(next, nextHidden) })
  const reorder = (next: string[][]) => { if (JSON.stringify(next) !== JSON.stringify(groups)) saveRail(next) }
  const moveBy = (section: string, delta: -1 | 1) => {
    const g = groups.findIndex((group) => group.includes(section))
    const i = groups[g]!.indexOf(section)
    if (delta < 0) reorder(i > 0 ? moveSection(groups, section, g, i - 1) : g > 0 ? moveSection(groups, section, g - 1, groups[g - 1]!.length) : groups)
    else reorder(i < groups[g]!.length - 1 ? moveSection(groups, section, g, i + 2) : g < groups.length - 1 ? moveSection(groups, section, g + 1, 0) : groups)
  }
  const sectionName = (section: string) => t(RAIL_SECTION_META[section]!.labelKey)

  const askRemove = async (id: ModuleId, section: string) => {
    const ok = await confirm({
      title: t("settings.modules.remove.title", { name: sectionName(section) }),
      description: t("settings.modules.remove.description"),
      confirmText: t("settings.modules.remove.confirm"),
      destructive: true,
    })
    if (!ok) return
    try {
      const result = await removeModule.mutateAsync({ id, confirm: true })
      utils.modules.config.setData(undefined, result.config)
      toast.success(result.exportPath ? t("settings.modules.remove.saved", { path: result.exportPath }) : t("settings.modules.remove.empty"))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
      void utils.modules.config.invalidate()
    }
  }

  const dropOn = (section: string, event: React.DragEvent, group: number, index: number) => {
    if (!dragging || dragging === section) return
    event.preventDefault()
    const box = event.currentTarget.getBoundingClientRect()
    setDrop({ group, index: event.clientY > box.top + box.height / 2 ? index + 1 : index })
  }
  const finishDrag = () => {
    if (dragging && drop) reorder(moveSection(groups, dragging, drop.group, drop.index))
    setDragging(null)
    setDrop(null)
  }

  return <SettingsSection
    id="modules"
    description={t("settings.modules.description")}
    actions={<Button type="button" variant="ghost" size="sm" disabled={!config.rail} onClick={() => void save({ rail: null })}><RotateCcw aria-hidden="true" />{t("settings.modules.reset")}</Button>}
  >
    <div className="modules-groups">
      {groups.map((group, g) => <SettingsGroup key={group.join(",")} className="modules-group" data-modules-group={g}>
        {group.map((section, i) => {
          const meta = RAIL_SECTION_META[section]
          if (!meta) return null
          const id = moduleOfSection(section)
          const on = id === null || isModuleOn(config, id)
          const shownOnRail = !hidden.includes(section)
          const Icon = meta.icon
          const name = sectionName(section)
          const canSplit = i > 0 && groups.length < MAX_RAIL_GROUPS
          const canJoin = i === 0 && g > 0
          const canRemove = id !== null && MODULES[id].removable
          const dropLine = drop && dragging && dragging !== section ? (drop.group === g && drop.index === i ? "before" : drop.group === g && drop.index === i + 1 && i === group.length - 1 ? "after" : undefined) : undefined
          return <SettingsRow
            key={section}
            className="modules-row"
            data-modules-section={section}
            data-on={on || undefined}
            data-dragging={dragging === section || undefined}
            data-drop={dropLine}
            onDragOver={(event) => dropOn(section, event, g, i)}
            onDrop={(event) => { event.preventDefault(); finishDrag() }}
            label={<span className="modules-name"><button
              type="button"
              className="modules-handle"
              draggable
              aria-label={t("settings.modules.drag", { name })}
              onDragStart={(event) => {
                setDragging(section)
                event.dataTransfer.effectAllowed = "move"
                const row = event.currentTarget.closest<HTMLElement>("[data-modules-section]")
                if (row) event.dataTransfer.setDragImage(row, 16, 16)
              }}
              onDragEnd={finishDrag}
              onKeyDown={(event) => {
                if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return
                event.preventDefault()
                moveBy(section, event.key === "ArrowUp" ? -1 : 1)
              }}
            ><GripVertical aria-hidden="true" /></button><Icon size={16} aria-hidden="true" />{name}</span>}
            description={t(meta.aboutKey)}
          >
            <div className="modules-controls">
              {id === null
                ? <Tooltip><TooltipTrigger asChild><span className="modules-locked" role="img" aria-label={t("settings.modules.locked")}><Lock aria-hidden="true" /></span></TooltipTrigger><TooltipContent>{t("settings.modules.locked")}</TooltipContent></Tooltip>
                : <>
                  {on && <Tooltip><TooltipTrigger asChild>
                    <button type="button" className="modules-icon-button" aria-label={t("settings.modules.showOnRail")} aria-pressed={shownOnRail} onClick={() => saveRail(groups, toggleHidden(hidden, section))}>{shownOnRail ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />}</button>
                  </TooltipTrigger><TooltipContent>{t("settings.modules.showOnRail")}</TooltipContent></Tooltip>}
                  <Switch checked={on} aria-label={t("settings.modules.enabled")} onCheckedChange={(checked) => void save({ modules: { [id]: checked ? "on" : "off" } })} />
                </>}
              {(canSplit || canJoin || canRemove) && <DropdownMenu>
                <DropdownMenuTrigger asChild><button type="button" className="modules-icon-button" aria-label={t("settings.modules.more", { name })}><MoreHorizontal aria-hidden="true" /></button></DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {canSplit && <DropdownMenuItem onSelect={() => reorder(addSeparator(groups, g, i))}>{t("settings.modules.addSeparator")}</DropdownMenuItem>}
                  {canJoin && <DropdownMenuItem onSelect={() => reorder(removeSeparator(groups, g))}>{t("settings.modules.removeSeparator")}</DropdownMenuItem>}
                  {canRemove && <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => void askRemove(id!, section)}>{t("settings.modules.remove.menu")}</DropdownMenuItem>}
                </DropdownMenuContent>
              </DropdownMenu>}
            </div>
          </SettingsRow>
        })}
      </SettingsGroup>)}
    </div>
  </SettingsSection>
}
