import type { Board } from "./model"

/** The `media/...` refs the boards draw (fills and strokes, instance overrides included), each once. */
export function mediaRefsOf(boards: readonly Board[]): string[] {
  const out = new Set<string>()
  const take = (paints: ReadonlyArray<{ type: string; imageRef?: string }> | undefined) => {
    for (const p of paints ?? []) if (p.type === "IMAGE" && p.imageRef?.startsWith("media/")) out.add(p.imageRef)
  }
  for (const b of boards) for (const n of b.nodes) {
    take(n.fills); take(n.strokes)
    for (const o of Object.values(n.overrides ?? {})) { take(o.fills as never); take(o.strokes as never) }
  }
  return [...out]
}
