/** Auto processes: one per resource group, built from the merged items (pure, run at merge time, never stored). */
import { idOfKey, resourceLabels, type StructureItemView, isStaticFileRoute } from "../../../../shared/structure"

export interface AutoProcess {
  id: string
  name: string
  endpoints: { key: string; label: string }[]
}

const titleCase = (s: string) => s.replace(/[-_]+/g, " ").replace(/ ?\/ ?/g, " / ").replace(/^./, (c) => c.toUpperCase())

// the rule lives in shared: the map folds the same routes into «Файлы сайта»
export { isStaticFileRoute }

/** `translate` names the one «Site files» process; without it the key is used. */
export function autoProcesses(items: readonly StructureItemView[], translate: (key: string) => string = (k) => k): AutoProcess[] {
  const byResource = new Map<string, AutoProcess>()
  const aiNames = new Map<string, string>()
  // route order: the order of the routes in the code (file, then line), not alphabetical
  const ordered = [...items].sort((a, b) => {
    const ea = a.evidence[0], eb = b.evidence[0]
    if (!ea || !eb) return 0
    return ea.file === eb.file ? ea.line - eb.line : ea.file < eb.file ? -1 : 1
  })
  // labels are per unit: two services may both have an «admin»
  const labelsByUnit = new Map<string, Map<string, string>>()
  for (const unit of new Set(ordered.map((i) => i.unit ?? ""))) {
    labelsByUnit.set(unit, resourceLabels(ordered.filter((i) => (i.unit ?? "") === unit && i.kind === "endpoint" && i.resource && !isStaticFileRoute(i)).map((i) => i.resource!)))
  }
  for (const item of ordered) {
    if (item.kind !== "endpoint") continue
    if (isStaticFileRoute(item)) {
      const g = item.unit ? `${item.unit}/\0files` : "\0files"
      const fp = byResource.get(g) ?? {
        id: `auto-${item.unit ? `${item.unit}-` : ""}site-files`.slice(0, 60),
        name: translate("structure.logic.siteFiles") + (item.unit ? ` (${item.unit})` : ""), endpoints: [],
      }
      fp.endpoints.push({ key: item.key, label: `${item.method ?? ""} ${item.path ?? ""}`.trim().slice(0, 80) })
      byResource.set(g, fp)
      continue
    }
    if (!item.resource) continue
    // in a multi-unit project every unit has its own processes (two services may both have /health or /users)
    const group = item.unit ? `${item.unit}/${item.resource}` : item.resource
    const label = labelsByUnit.get(item.unit ?? "")?.get(item.resource) ?? item.resource
    // An agent's group is named as written; a path segment is made readable
    const shown = item.groupAi ? label : titleCase(label)
    const slugPart = /^[a-z0-9/_-]+$/i.test(item.resource) ? item.resource.replace(/\//g, "-") : idOfKey(item.resource)
    const p = byResource.get(group) ?? {
      id: `auto-${item.unit ? `${item.unit}-` : ""}${slugPart}`.slice(0, 60),
      name: (item.unit ? `${shown} (${item.unit})` : shown).slice(0, 80), endpoints: [],
    }
    if (item.groupAi) aiNames.set(p.id, p.name)
    p.endpoints.push({ key: item.key, label: `${item.method ?? ""} ${item.path ?? ""}`.trim().slice(0, 80) })
    byResource.set(group, p)
  }
  // an agent's groups read in name order, path-made ones in id order
  const sortKey = (p: AutoProcess) => aiNames.get(p.id) ?? p.id
  return [...byResource.values()].sort((a, b) => (aiNames.has(a.id) || aiNames.has(b.id) ? sortKey(a).localeCompare(sortKey(b)) : a.id < b.id ? -1 : 1))
}
