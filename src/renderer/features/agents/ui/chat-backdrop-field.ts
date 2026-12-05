/**
 * The chat background's geometry, free of the DOM: a seeded noise field
 * («рельеф»), its contour lines (marching squares), and the bumps that make it
 * react: the cursor's lens, the slow drift while the agent answers and the
 * ripple a sent message starts at the composer.
 */

export type ChatBackdropMode = "binary" | "relief" | "dots" | "none"

export const CHAT_BACKDROP_MODES: readonly ChatBackdropMode[] = ["binary", "relief", "dots", "none"]

/** A small fast PRNG (mulberry32): the same seed always gives the same relief. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10)

/** Smooth 2D value noise in [-1, 1] over a 256-cell lattice that wraps. */
export function createNoise(seed: number): (x: number, y: number) => number {
  const random = seededRandom(seed)
  const size = 256
  const values = new Float32Array(size * size)
  for (let i = 0; i < values.length; i += 1) values[i] = random() * 2 - 1
  const at = (ix: number, iy: number) => values[(((iy % size) + size) % size) * size + (((ix % size) + size) % size)]!
  return (x, y) => {
    const ix = Math.floor(x), iy = Math.floor(y)
    const fx = fade(x - ix), fy = fade(y - iy)
    const a = at(ix, iy), b = at(ix + 1, iy), c = at(ix, iy + 1), d = at(ix + 1, iy + 1)
    const top = a + (b - a) * fx, bottom = c + (d - c) * fx
    return top + (bottom - top) * fy
  }
}

export interface Ripple { x: number; y: number; /** seconds since it started */ age: number }

export interface FieldState {
  /** Drift offset in field units (grows only while the agent answers). */
  drift: number
  /** The cursor lens, already eased: strength 0 means none. */
  lens: { x: number; y: number; strength: number } | null
  ripples: readonly Ripple[]
}

export const LENS_RADIUS = 90
export const RIPPLE_SECONDS = 1.6
const RIPPLE_SPEED = 520
const RIPPLE_WIDTH = 34
const SCALE = 1 / 300

/** The relief at a point (CSS px): two octaves of noise plus the lens bump and the ripple rings. */
export function fieldAt(noise: (x: number, y: number) => number, x: number, y: number, state: FieldState): number {
  const u = x * SCALE + state.drift, v = y * SCALE + state.drift * 0.35
  let value = noise(u, v) + 0.45 * noise(u * 2.1 + 17.3, v * 2.1 - 9.1)
  const lens = state.lens
  if (lens && lens.strength > 0) {
    const dx = x - lens.x, dy = y - lens.y
    value += 0.32 * lens.strength * Math.exp(-(dx * dx + dy * dy) / (2 * LENS_RADIUS * LENS_RADIUS))
  }
  for (const ripple of state.ripples) {
    if (ripple.age < 0 || ripple.age >= RIPPLE_SECONDS) continue
    const radius = ripple.age * RIPPLE_SPEED
    const d = Math.hypot(x - ripple.x, y - ripple.y) - radius
    value += 0.28 * (1 - ripple.age / RIPPLE_SECONDS) * Math.exp(-(d * d) / (2 * RIPPLE_WIDTH * RIPPLE_WIDTH))
  }
  return value
}

/** Field values on a grid of `cell` px covering width × height (one extra row and column). */
export function sampleGrid(width: number, height: number, cell: number, sample: (x: number, y: number) => number) {
  const cols = Math.ceil(width / cell) + 1
  const rows = Math.ceil(height / cell) + 1
  const values = new Float32Array(cols * rows)
  for (let j = 0; j < rows; j += 1) for (let i = 0; i < cols; i += 1) values[j * cols + i] = sample(i * cell, j * cell)
  return { cols, rows, cell, values }
}

/** Iso-levels the relief draws: evenly spaced, so line density reads as slope. */
export function contourLevels(step = 0.11, span = 1.4): number[] {
  const levels: number[] = []
  for (let level = -span; level <= span + 1e-9; level += step) levels.push(Math.round(level * 1000) / 1000)
  return levels
}

/**
 * Contour segments of a sampled grid at the given levels (marching squares):
 * a flat list x1, y1, x2, y2 per segment, in CSS px.
 */
export function contourSegments(grid: ReturnType<typeof sampleGrid>, levels: readonly number[]): Float32Array {
  const { cols, rows, cell, values } = grid
  const out: number[] = []
  const lerp = (a: number, b: number, level: number) => (a === b ? 0.5 : (level - a) / (b - a))
  for (let j = 0; j < rows - 1; j += 1) {
    for (let i = 0; i < cols - 1; i += 1) {
      const a = values[j * cols + i]!, b = values[j * cols + i + 1]!
      const c = values[(j + 1) * cols + i + 1]!, d = values[(j + 1) * cols + i]!
      const min = Math.min(a, b, c, d), max = Math.max(a, b, c, d)
      const x = i * cell, y = j * cell
      for (const level of levels) {
        if (level < min || level > max) continue
        const index = (a > level ? 8 : 0) | (b > level ? 4 : 0) | (c > level ? 2 : 0) | (d > level ? 1 : 0)
        if (index === 0 || index === 15) continue
        // Edge crossings: top (a-b), right (b-c), bottom (d-c), left (a-d)
        const top = () => [x + cell * lerp(a, b, level), y]
        const right = () => [x + cell, y + cell * lerp(b, c, level)]
        const bottom = () => [x + cell * lerp(d, c, level), y + cell]
        const left = () => [x, y + cell * lerp(a, d, level)]
        const push = (p: number[], q: number[]) => out.push(p[0]!, p[1]!, q[0]!, q[1]!)
        switch (index) {
          case 1: case 14: push(left(), bottom()); break
          case 2: case 13: push(bottom(), right()); break
          case 3: case 12: push(left(), right()); break
          case 4: case 11: push(top(), right()); break
          case 6: case 9: push(top(), bottom()); break
          case 7: case 8: push(left(), top()); break
          case 5: push(left(), top()); push(bottom(), right()); break
          case 10: push(top(), right()); push(left(), bottom()); break
        }
      }
    }
  }
  return Float32Array.from(out)
}

/** Dot positions of the «Точки» grid, pushed away from the lens and the ripples. */
export function dotPositions(width: number, height: number, spacing: number, state: FieldState): Float32Array {
  const out: number[] = []
  for (let y = spacing / 2; y < height; y += spacing) {
    for (let x = spacing / 2; x < width; x += spacing) {
      let px = x, py = y
      const lens = state.lens
      if (lens && lens.strength > 0) {
        const dx = x - lens.x, dy = y - lens.y, d = Math.hypot(dx, dy) || 1
        const push = 7 * lens.strength * Math.exp(-(d * d) / (2 * LENS_RADIUS * LENS_RADIUS))
        px += (dx / d) * push; py += (dy / d) * push
      }
      for (const ripple of state.ripples) {
        if (ripple.age < 0 || ripple.age >= RIPPLE_SECONDS) continue
        const dx = x - ripple.x, dy = y - ripple.y, d = Math.hypot(dx, dy) || 1
        const off = d - ripple.age * RIPPLE_SPEED
        const push = 5 * (1 - ripple.age / RIPPLE_SECONDS) * Math.exp(-(off * off) / (2 * RIPPLE_WIDTH * RIPPLE_WIDTH))
        px += (dx / d) * push; py += (dy / d) * push
      }
      out.push(px, py)
    }
  }
  return Float32Array.from(out)
}

/** Frames at most every this many ms (≈30 fps). */
export const FRAME_MS = 33

/** Whether a frame may run now: never above ~30 fps. */
export const frameDue = (now: number, last: number) => now - last >= FRAME_MS - 1

/** Animation runs only when the chat is on screen, the window visible, motion allowed and the Mac is not on battery. */
export function canAnimate(flags: { visible: boolean; onScreen: boolean; reducedMotion: boolean; onBattery: boolean }): boolean {
  return flags.visible && flags.onScreen && !flags.reducedMotion && !flags.onBattery
}
