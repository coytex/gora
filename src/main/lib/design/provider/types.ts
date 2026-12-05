/**
 * «Схема» talks to "a connected design plugin": a plugin whose overlay names the MCP tools that create, read and fetch a design
 * (`capabilities.design`, shared/plugin-ext.ts). It never knows which service that is.
 *
 * What the first plugin's documentation (its generations API documentation and openapi.json) fixed, before this was written:
 *  - `create` takes `{prompt, count 1..4, reference_ids?}`; with count above 1 the answer is a LIST, `{object:"list", data:[...]}`, and each
 *    element is its own generation with its own id - so a request of N directions is N remote ids, kept per direction (meta.directions[i].remoteId);
 *  - `reference_ids` take ids of finished generations (a direction's own remote id), up to 5;
 *  - a generation's `status` is pending | processing | completed | failed | canceled | deleted, `error` explains a failure;
 *  - the page is fetched as a private `html_url` (download tool) or as the HTML itself (html tool), which is large: it is stored in the
 *    project and never passed through a model;
 *  - nothing sets the size of the page, so the device goes into the prompt as a sentence.
 */
import type { DesignDevice } from "../../../../shared/plugin-ext"

export type GenState = "pending" | "ready" | "failed"

export interface Direction {
  index: number
  /** The remote generation of this direction (what `reference_ids` take). Null when the provider has none. */
  remoteId: string | null
  state: GenState
  error?: string
}

export interface GenMeta {
  plugin: string
  brief: string
  device: DesignDevice
  count: number
  state: GenState
  error?: string
  directions: Direction[]
  basedOn?: { genId: string; index: number }
  pickedBoardId?: string
  pickedIndex?: number
  createdAt: number
  startedBy: "owner" | "agent"
}

export interface DesignProvider {
  /** Starts the generations: one remote id per direction. */
  create(input: { brief: string; count: number; device: DesignDevice; referenceIds: string[] }): Promise<{ remoteIds: string[] }>
  status(remoteId: string): Promise<{ state: GenState; error?: string }>
  html(remoteId: string): Promise<string>
  account?(): Promise<{ credits: number | null }>
}

export class ProviderError extends Error {
  constructor(readonly code: "bad_answer" | "failed", message: string) { super(message); this.name = "ProviderError" }
}
