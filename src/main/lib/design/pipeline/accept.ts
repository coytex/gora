/**
 * The owner's acceptance of a built screen. It records the screen file's hash and the ids of the pictures the owner looked at; an edit of the
 * screen file or a newer picture ends it (the screen reads «built» again, see `acceptanceState`). Comments go to the screen's card as notes.
 * Used by the owner-only procedures design.acceptScreen / unacceptScreen / noteScreen; agents have no way in.
 */
import { designFilePath } from "../../../../shared/design"
import { runDesignChecks } from "../checks"
import { screenFileHash, type PipelineScreenView, type ScreenAcceptance, type ScreenNote } from "../../../../shared/design-pipeline"
import type { KvSqlite } from "../../db/kv"
import type { LoadedDesign } from "../store"
import { liveShots, type ShotDeps } from "../shots"
import { screenVerdicts } from "./status"
import { acceptScreen, noteScreen, unacceptScreen } from "./state"

export type AcceptFailure = "no-screen" | "not-built" | "no-shots" | "shots-changed"
export type AcceptOutcome =
  | { ok: true; view: PipelineScreenView; acceptance: ScreenAcceptance }
  | { ok: false; code: AcceptFailure; message: string }

export interface AcceptInput {
  projectId: string
  loaded: LoadedDesign
  screen: string
  comment?: string
  /** Accept with no picture at all (the owner says so explicitly). */
  withoutShots?: boolean
  /** The pictures the owner was shown: when they are not the ones attached now, the acceptance is refused (look again). */
  seenShotIds?: readonly string[]
  now: number
  sqlite?: KvSqlite
  shots?: ShotDeps
}

const viewOf = (input: Pick<AcceptInput, "projectId" | "loaded" | "screen" | "now" | "sqlite" | "shots">): PipelineScreenView | null =>
  screenVerdicts({ loaded: input.loaded, projectId: input.projectId, now: input.now, reports: runDesignChecks(input.loaded), sqlite: input.sqlite, shots: input.shots }).get(input.screen)?.view ?? null

/** Accept a screen that is built (or already accepted: it is accepted again as it is now). */
export function acceptScreenNow(input: AcceptInput): AcceptOutcome {
  const { loaded, projectId, screen, sqlite } = input
  if (!loaded.screens.some((s) => s.key === screen)) return { ok: false, code: "no-screen", message: "No such screen in the design." } // i18n-ignore: server message
  const before = viewOf(input)
  if (!before || (before.status !== "built" && before.status !== "accepted")) {
    return { ok: false, code: "not-built", message: `The screen is ${before?.status ?? "unknown"}: only a built screen can be accepted (the code is found and the checks are clean).` } // i18n-ignore: server message
  }
  const shots = liveShots(projectId, { sqlite, ...input.shots }).filter((s) => s.screen === screen)
  if (shots.length === 0 && !input.withoutShots) return { ok: false, code: "no-shots", message: "The screen has no pictures: attach them, or accept it without pictures explicitly." } // i18n-ignore: server message
  if (input.seenShotIds) {
    const seen = [...input.seenShotIds].sort().join(",")
    if (seen !== shots.map((s) => s.id).sort().join(",")) return { ok: false, code: "shots-changed", message: "The pictures changed while you were looking: look at the new ones, then accept." } // i18n-ignore: server message
  }
  const path = designFilePath(screen)
  const content = path ? loaded.files.find((f) => f.path === path)?.content ?? "" : ""
  const acceptance = acceptScreen(projectId, {
    screen, hash: screenFileHash(content), shotIds: shots.map((s) => s.id), ...(input.comment ? { comment: input.comment } : {}), ...(shots.length === 0 ? { withoutShots: true } : {}),
  }, input.now, sqlite)
  const view = viewOf(input)
  return { ok: true, acceptance, view: view! }
}

/** Take the acceptance back; the comment says what to fix and stays on the card. */
export function unacceptScreenNow(input: Pick<AcceptInput, "projectId" | "loaded" | "screen" | "comment" | "now" | "sqlite" | "shots">): { ok: true; wasAccepted: boolean; view: PipelineScreenView } | { ok: false; code: "no-screen"; message: string } {
  if (!input.loaded.screens.some((s) => s.key === input.screen)) return { ok: false, code: "no-screen", message: "No such screen in the design." } // i18n-ignore: server message
  const wasAccepted = unacceptScreen(input.projectId, input.screen, input.comment, input.now, input.sqlite)
  return { ok: true, wasAccepted, view: viewOf(input)! }
}

/** A comment on the card that changes no acceptance. */
export function commentScreenNow(input: Pick<AcceptInput, "projectId" | "loaded" | "screen" | "now" | "sqlite"> & { text: string }): { ok: true; note: ScreenNote } | { ok: false; code: "no-screen"; message: string } {
  if (!input.loaded.screens.some((s) => s.key === input.screen)) return { ok: false, code: "no-screen", message: "No such screen in the design." } // i18n-ignore: server message
  return { ok: true, note: noteScreen(input.projectId, input.screen, input.text, input.now, input.sqlite) }
}
