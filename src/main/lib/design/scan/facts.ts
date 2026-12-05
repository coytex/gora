/**
 * What the extractors hand to the scan driver and to drift, extract and the stage-3 checks. Plain data (no AST nodes), so every
 * stage is testable alone. The persisted result is the contract src/shared/design-scan.ts; these types are the in-memory form.
 */
import type {
  ScanBinding, ScanComponent, ScanCoverage, ScanRoute, ScanStack, ScanToken,
} from "../../../../shared/design-scan"

/** A request of the server structure (code snapshot merged with the plan), as bindings and checks need it. */
export interface EndpointFact {
  /** The structure key: `endpoint:GET /api/orders/{}` (a unit prefix may be there in a multi-service project). */
  key: string
  method: string
  /** The display path with the code's parameter names. */
  path: string
  inCode: boolean
  /** Planned and approved by the owner (plan state "approved"). */
  approved: boolean
}

/** Literal colours, sizes and spacing values in one file, outside token declarations. */
export interface RawFact {
  file: string
  colors: number
  sizes: number
  spacing: number
  /** 1-based lines of the first literals (at most 20), for messages. */
  lines: number[]
}

/** One client call found in code and reached from a screen. */
export interface CallFact {
  file: string
  line: number
  method: string
  /** The canonical key of the call as written: `endpoint:GET /api/orders/{}`. */
  callKey: string
  /** The structure endpoint it matched uniquely, or null. A call that cannot be matched is counted, never guessed. */
  endpoint: string | null
}

export type StateName = "loading" | "empty" | "error"
export interface StateEvidence {
  found: boolean
  /** Where the sign of the state is, when found. */
  file?: string
  line?: number
}
/** What the code of a screen shows for the states a heuristic can see. Only ever a hint: the drift item is `probable`. */
export type StateHints = Record<StateName, StateEvidence>

export interface ScanFacts {
  stacks: ScanStack[]
  routes: ScanRoute[]
  tokens: ScanToken[]
  components: ScanComponent[]
  raw: RawFact[]
  bindings: ScanBinding[]
  /** Call sites behind the bindings (same order of discovery), with the endpoint they matched. */
  calls: Array<CallFact & { screen: string }>
  /** Route id -> hints. */
  states: Record<string, StateHints>
  coverage: ScanCoverage
}

export interface ScanRoutesResult {
  routes: ScanRoute[]
  /** Routes that are not screens: framework route modules without a component (resource routes, counted as handlers) and redirect-only routes. */
  ignored?: { handlers: number; redirects: number }
}
export interface NextRoutesResult extends Pick<ScanRoutesResult, "routes"> {
  /** Route files counted but not turned into screens. */
  ignored: { parallel: number; intercepting: number; layouts: number; handlers: number }
}
