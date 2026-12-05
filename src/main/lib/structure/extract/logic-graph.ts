/** The map: flows and client calls aggregated into app/endpoint/module/table/service/queue nodes and labelled edges. */
import { idOfKey, LOGIC_LIMITS, queueKey, type AppNode, type ClientCall, type Evidence, type Flow, type FlowConfidence, type FlowStep, type MapEdge, type MapNode, type MapRelation } from "../../../../shared/structure"
import type { ConsumerFlowInfo } from "./flow"

export interface GraphInput {
  flows: Flow[]
  handlerFiles: Map<string, string>
  apps: AppNode[]
  clientCalls: ClientCall[]
  consumers: ConsumerFlowInfo[]
  /** table key -> true when it is known (db steps already carry table keys). */
}

export const moduleKey = (file: string) => `module:${file.replace(/\.[^./]+$/, "")}`

export function buildLogicGraph(input: GraphInput): { modules: MapNode[]; edges: MapEdge[]; truncated: boolean } {
  const modules = new Map<string, MapNode>()
  const edges = new Map<string, MapEdge>()
  let truncated = false

  const module = (file: string): string => {
    const key = moduleKey(file)
    if (!modules.has(key) && modules.size < LOGIC_LIMITS.mapNodes) {
      const slash = file.lastIndexOf("/")
      const base = file.slice(slash + 1).replace(/\.[^.]+$/, "")
      modules.set(key, { key, kind: "module", label: base.slice(0, 160), ...(slash > 0 ? { group: file.slice(0, slash).slice(0, 120) } : {}), file: file.slice(0, 500) })
    }
    return key
  }
  const edge = (from: string, to: string, relation: MapRelation, evidence: Evidence | undefined, confidence: FlowConfidence) => {
    const k = `${from}>${relation}>${to}`
    const hit = edges.get(k)
    if (hit) {
      hit.count++
      if (evidence && hit.evidence.length < 3) hit.evidence.push(evidence)
      if (confidence === "inexact") hit.confidence = "inexact"
      return
    }
    if (edges.size >= LOGIC_LIMITS.mapEdges) { truncated = true; return }
    edges.set(k, { id: idOfKey(k), from, to, relation, count: 1, evidence: evidence ? [evidence] : [], confidence })
  }

  const walk = (steps: readonly FlowStep[], owner: string, curFile: string) => {
    for (const s of steps) {
      const ev = s.evidence[0]
      switch (s.kind) {
        case "call": {
          if (s.file !== curFile) {
            const m = module(s.file)
            edge(owner, m, "calls", ev, s.confidence)
            walk(s.steps, m, s.file)
          } else walk(s.steps, owner, curFile)
          break
        }
        case "db": {
          const rel: MapRelation = s.op === "select" || s.op === "query" ? "reads" : "writes"
          for (const t of s.tables) edge(owner, t, rel, ev, s.confidence)
          for (const j of s.joins ?? []) edge(owner, j, "reads", ev, s.confidence)
          break
        }
        case "external": edge(owner, s.service, "calls", ev, s.confidence); break
        case "publish": edge(owner, s.queue, "publishes", ev, s.confidence); break
        case "tx": walk(s.steps, owner, curFile); break
        case "branch": walk(s.then, owner, curFile); if (s.else) walk(s.else, owner, curFile); break
        default: break
      }
    }
  }

  for (const flow of input.flows) {
    if (flow.entry.kind === "endpoint") {
      const file = input.handlerFiles.get(flow.entry.endpoint)
      if (file) walk(flow.steps, flow.entry.endpoint, file)
    } else {
      const queue = flow.entry.queue
      const c = input.consumers.find((x) => queueKey(x.name) === queue || x.queue === queue)
      const file = c?.fnFile ?? c?.file
      if (file) walk(flow.steps, module(file), file)
    }
  }
  for (const c of input.consumers) {
    const file = c.fnFile ?? c.file
    edge(c.queue, module(file), "consumes", { file: c.file, line: c.line }, "exact")
  }

  const appKeys = new Set(input.apps.map((a) => a.key))
  for (const call of input.clientCalls) {
    if (call.endpoint && appKeys.has(call.app)) edge(call.app, call.endpoint, "requests", call.evidence[0], "exact")
  }

  const appNodes: MapNode[] = input.apps.map((a) => ({ key: a.key, kind: "app", label: a.name.slice(0, 160), group: a.dir.slice(0, 120) }))
  return { modules: [...appNodes, ...modules.values()].slice(0, LOGIC_LIMITS.mapNodes), edges: [...edges.values()], truncated }
}
