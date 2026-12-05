/** Shared bits of the chat backdrops: the «message sent» event and the app's colour tokens as r, g, b. */

export const RIPPLE_EVENT = "gora:chat-ripple"

/** A colour token (e.g. "hsl(var(--foreground))") as r, g, b; themes may set the variable in any format. */
export function tokenRgb(host: HTMLElement, css: string, fallback: [number, number, number] = [128, 128, 128]): [number, number, number] {
  const probe = document.createElement("span")
  probe.style.cssText = `position:absolute;visibility:hidden;color:${css}`
  host.appendChild(probe)
  const match = getComputedStyle(probe).color.match(/\d+(\.\d+)?/g)
  probe.remove()
  return match && match.length >= 3 ? [Number(match[0]), Number(match[1]), Number(match[2])] : fallback
}

/** `a` with `share` of `b` mixed in. */
export const mixRgb = (a: readonly number[], b: readonly number[], share: number): [number, number, number] =>
  [0, 1, 2].map((i) => Math.round(a[i]! * (1 - share) + b[i]! * share)) as [number, number, number]

/** The rectangle a backdrop canvas covers, in its parent's coordinates: the target scroller alone, or (fill) the whole parent so the pattern also runs behind the composer and the gutters. */
export function coverRect(box: HTMLElement | null, host: HTMLElement, fill: boolean): { top: number; left: number; width: number; height: number } {
  if (fill) return { top: 0, left: 0, width: host.clientWidth, height: host.clientHeight }
  return { top: box?.offsetTop ?? 0, left: box?.offsetLeft ?? 0, width: box ? box.clientWidth : 0, height: box ? box.clientHeight : 0 }
}
