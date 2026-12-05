import type { Runtime } from "../types"
import { createNodeEventSink, type NodeEventSinkOptions } from "./events"
import { createNodeRuntimeHost, type NodeRuntimeHostOptions } from "./host"
import { createNodeLifecycle, type NodeLifecycleController } from "./lifecycle"
import { createNodeNativeOps } from "./native"
import { createNodeSecretStore } from "./secrets"
import type { ReplayableEventSink } from "../events"

export interface NodeRuntimeOptions extends NodeRuntimeHostOptions {
  events?: NodeEventSinkOptions
}

/** The server runtime; the entry keeps the typed sink and lifecycle controller. */
export interface NodeRuntime extends Runtime {
  events: ReplayableEventSink
  lifecycle: NodeLifecycleController
}

/**
 * Compose the headless runtime for `src/server/main.ts` (and for tests that
 * exercise the real Node adapters against a temp profile): file-key secrets
 * under `${profile}/data`, a replayable event sink, trash-only native ops and
 * the signal-driven lifecycle.
 */
export function createNodeRuntime(options: NodeRuntimeOptions): NodeRuntime {
  const host = createNodeRuntimeHost(options)
  return {
    host,
    secrets: createNodeSecretStore({ dataDir: host.paths.data }),
    events: createNodeEventSink(options.events),
    native: createNodeNativeOps({ trashDir: host.paths.trash }),
    lifecycle: createNodeLifecycle(),
  }
}

export { createNodeRuntimeHost } from "./host"
export type { NodeRuntimeHostOptions } from "./host"
export type { NodeLifecycleController } from "./lifecycle"
