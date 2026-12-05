/** Pure helpers of «Схема → Экраны → Сгенерировать» (the panel that talks to a connected design plugin). */

export interface GenRunLike { genId: string; brief: string; device: string; createdAt: number; state: string; count: number; pickedBoardId: string | null; basedOn?: BasedOn | null }
export type BasedOn = { genId: string; index: number }

export const basedKey = (b: BasedOn | null): string => (b ? `${b.genId}:${b.index}` : "")
export function parseBased(value: string): BasedOn | null {
  const m = /^(.+):([0-3])$/.exec(value)
  return m ? { genId: m[1]!, index: Number(m[2]) } : null
}

/** The picks the owner made on this device, by run: which direction landed on the canvas (the list only knows the board). */
export function readPicks(raw: string | null): Record<string, number> {
  try {
    const v = JSON.parse(raw ?? "{}") as unknown
    if (!v || typeof v !== "object") return {}
    return Object.fromEntries(Object.entries(v).filter(([, i]) => typeof i === "number" && i >= 0 && i <= 3)) as Record<string, number>
  } catch { return {} }
}

/** The run the next screen is built on by default: the newest run that has a pick. */
export function defaultBasedOn(runs: readonly GenRunLike[], picks: Record<string, number>): BasedOn | null {
  const run = [...runs].sort((a, b) => b.createdAt - a.createdAt).find((r) => r.pickedBoardId)
  return run ? { genId: run.genId, index: picks[run.genId] ?? 0 } : null
}

/** The samples the «Основан на» list offers: every run that was picked from (its picked direction). */
export function basedOnOptions(runs: readonly GenRunLike[], picks: Record<string, number>): Array<{ value: string; label: string }> {
  return [...runs].sort((a, b) => b.createdAt - a.createdAt).filter((r) => r.pickedBoardId).map((r) => ({ value: basedKey({ genId: r.genId, index: picks[r.genId] ?? 0 }), label: r.brief.length > 48 ? `${r.brief.slice(0, 47)}…` : r.brief }))
}

export const hasPending = (state: string, directions: ReadonlyArray<{ state: string }>): boolean => state === "pending" || directions.some((d) => d.state === "pending")
