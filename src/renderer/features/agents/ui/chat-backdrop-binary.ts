/**
 * «Двоичный код»: 0s and 1s carried by a smooth flow — curl noise plus a few
 * slowly wandering vortices — so the digits stream along swirling currents
 * that gently merge. Not falling rain: the flow is divergence-free, so the
 * digits stay evenly spread. The cursor adds a soft local vortex, a sent
 * message one swirl from the composer, and the flow quickens while the agent
 * answers. Pure: no DOM, no clock; the caller passes time and size.
 */
import { createNoise, seededRandom } from "./chat-backdrop-field"

export interface Vortex { x: number; y: number; /** px²/s; the sign is the turning direction */ strength: number; core: number; reach: number }

export interface BinaryInputs {
  /** Seconds since the field started (moves the noise and the wandering vortices). */
  time: number
  /** The cursor's vortex, already eased (strength 0: none). */
  cursor: { x: number; y: number; strength: number } | null
  /** Swirls from sent messages: where they started and how old they are (s). */
  swirls: ReadonlyArray<{ x: number; y: number; age: number }>
  /** 1 normally, faster while the agent answers. */
  speed: number
}

export const SWIRL_SECONDS = 2.2
/** Flow speed-up while the agent answers, at «Ярко» (the other levels scale it down). */
export const STREAMING_SPEED = 1.4

export type BinaryIntensity = "quiet" | "normal" | "bright"

/** Everything «Заметность» changes: how visible, how dense, how fast and how reactive the stream is. */
export interface BinaryTuning {
  /** Digit opacity in still water, and how much faster currents add. */
  baseAlpha: number
  boostAlpha: number
  /** Share of the accent colour mixed into the foreground token (0: neutral). */
  accentShare: number
  /** What is left under the message column (1: the same everywhere, no digit-free stripe behind the messages). */
  columnInside: number
  /** One digit per spacing² px. */
  spacing: number
  /** Glyph size relative to 8 × 12 px. */
  glyphScale: number
  /** Flow and vortex-drift speed (1 = «Ярко»). */
  flow: number
  /** Mean seconds between a digit's 0↔1 flips: min + spread / 2 (the gaps themselves are random). */
  flipMin: number
  flipSpread: number
  /** The cursor's vortex: strength, size and how fast it eases in (per second). */
  cursorStrength: number
  cursorCore: number
  cursorReach: number
  cursorEase: number
  /** Strength of the swirl a sent message starts (0: none). */
  swirl: number
  /** Flow multiplier while the agent answers (1: no speed-up). */
  streaming: number
  /** Frame interval in ms while something happens (it stops when nothing does); null: a still texture, no animation frames at all. */
  frameMs: number | null
}

/**
 * «Тихо» is a calm texture you notice only when you look for it: 40 % of the
 * old opacity, neutral colour, half the
 * digits. It moves slowly and calmly: 8 fps (`frameMs: 125`), only while
 * something happens (the scheduler's stop rules apply as on every level), and
 * the cursor's vortex still reacts. A still texture (`frameMs: null`, zero
 * frames) is what a level without a frame rate would be; the explicit off
 * mode ("none") draws no canvas at all.
 * «Обычно» and «Ярко» move while something happens. «Ярко» is the first version.
 */
/** «Тихо» frame interval: 8 fps, slow and calm. */
export const QUIET_FRAME_MS = 125

export const BINARY_PRESETS: Record<BinaryIntensity, BinaryTuning> = {
  quiet: {
    baseAlpha: 0.024, boostAlpha: 0.012, accentShare: 0, columnInside: 1, spacing: 28, glyphScale: 0.85, flow: 1 / 3,
    flipMin: 600, flipSpread: 1200, cursorStrength: 1300, cursorCore: 36, cursorReach: 110, cursorEase: 1.2,
    swirl: 0, streaming: 1, frameMs: QUIET_FRAME_MS,
  },
  normal: {
    baseAlpha: 0.042, boostAlpha: 0.05, accentShare: 0.12, columnInside: 1, spacing: 24, glyphScale: 0.92, flow: 0.6,
    flipMin: 40, flipSpread: 120, cursorStrength: 2600, cursorCore: 40, cursorReach: 140, cursorEase: 2.5,
    swirl: 0.5, streaming: 1.2, frameMs: 40,
  },
  bright: {
    baseAlpha: 0.06, boostAlpha: 0.1, accentShare: 0.25, columnInside: 0.5, spacing: 20, glyphScale: 1, flow: 1,
    flipMin: 1.5, flipSpread: 6, cursorStrength: 4200, cursorCore: 46, cursorReach: 170, cursorEase: 4,
    swirl: 1, streaming: STREAMING_SPEED, frameMs: 33,
  },
}
/** Glyph cell in CSS px (an 8 × 12 monospace digit). */
export const GLYPH_W = 8
export const GLYPH_H = 12
const FLOW_CELL = 48
const NOISE_SCALE = 1 / 420
const BASE_FLOW = 26

/** How many digits a box gets: one per `spacing`² px, fewer on large windows, never above `max`. */
export function glyphBudget(width: number, height: number, max: number, spacing = BINARY_PRESETS.bright.spacing): number {
  const area = Math.max(0, width) * Math.max(0, height)
  let count = area / (spacing * spacing)
  // Large windows: thin out beyond ~1.2 Mpx instead of growing without bound
  const big = 1_200_000
  if (area > big) count = big / (spacing * spacing) + (area - big) / (spacing * spacing * 2.2)
  return Math.max(0, Math.min(max, Math.round(count)))
}

/** Lamb–Oseen-like vortex velocity at (x, y), fading out beyond `reach`. */
export function vortexVelocity(v: Vortex, x: number, y: number): [number, number] {
  const dx = x - v.x, dy = y - v.y
  const r2 = dx * dx + dy * dy
  if (r2 < 1e-6) return [0, 0]
  const swirl = (v.strength / r2) * (1 - Math.exp(-r2 / (v.core * v.core))) * Math.exp(-r2 / (v.reach * v.reach))
  return [-dy * swirl, dx * swirl]
}

/** The 2–4 wandering vortices at a time: slow Lissajous paths inside the box, alternating turn. */
export function wanderingVortices(width: number, height: number, time: number, count = 3): Vortex[] {
  const out: Vortex[] = []
  const n = Math.max(2, Math.min(4, count))
  for (let i = 0; i < n; i += 1) {
    const phase = i * 2.17
    const x = width * (0.5 + 0.36 * Math.sin(time * (0.021 + i * 0.006) + phase))
    const y = height * (0.5 + 0.34 * Math.sin(time * (0.017 + i * 0.005) + phase * 1.7))
    out.push({ x, y, strength: (i % 2 === 0 ? 1 : -1) * 5200, core: 70, reach: Math.max(220, Math.min(width, height) * 0.45) })
  }
  return out
}

export interface BinaryField {
  readonly count: number
  readonly x: Float32Array
  readonly y: Float32Array
  /** 0 or 1. */
  readonly glyph: Uint8Array
  /** Speed in px/s after the last step (drives brightness). */
  readonly speed: Float32Array
  /** Seconds the digit has lived (fades in) and has left (fades out). */
  readonly age: Float32Array
  readonly life: Float32Array
  /** 0↔1 flips so far (respawns do not count). */
  readonly flips: number
  resize(width: number, height: number, count: number): void
  step(dt: number, inputs: BinaryInputs): void
  /** The flow velocity (px/s) at a point, with every vortex, for tests and brightness. */
  velocity(x: number, y: number, inputs: BinaryInputs): [number, number]
}

export function createBinaryField(seed: number, width: number, height: number, count: number, tuning: BinaryTuning = BINARY_PRESETS.bright): BinaryField {
  const noise = createNoise(seed)
  const random = seededRandom(seed ^ 0x5bd1e995)
  let w = width, h = height, n = 0, flips = 0
  let x = new Float32Array(0), y = new Float32Array(0), glyph = new Uint8Array(0)
  let speed = new Float32Array(0), age = new Float32Array(0), life = new Float32Array(0), flipIn = new Float32Array(0)
  // The noise part of the flow on a coarse grid, refreshed each step and sampled bilinearly
  let cols = 0, rows = 0, gridU = new Float32Array(0), gridV = new Float32Array(0)

  // Flips come at a steady rate (exponential gaps with the level's mean), so digits that live
  // shorter than the mean gap still flip as often per minute as the level says
  const meanFlip = tuning.flipMin + tuning.flipSpread / 2
  const nextFlip = () => -Math.log(1 - random()) * meanFlip
  const spawn = (i: number, initial: boolean) => {
    x[i] = random() * w; y[i] = random() * h
    glyph[i] = random() < 0.5 ? 0 : 1
    // Slower flow, longer lives: digits drift further instead of popping in and out more often
    life[i] = (6 + random() * 10) / tuning.flow
    age[i] = initial ? random() * life[i]! : 0
    flipIn[i] = nextFlip()
    speed[i] = 0
  }

  const resize = (width: number, height: number, count: number) => {
    w = Math.max(1, width); h = Math.max(1, height)
    const keep = Math.min(n, count)
    const grow = <T extends Float32Array | Uint8Array>(old: T, make: (k: number) => T) => { const next = make(count); next.set(old.subarray(0, keep)); return next }
    x = grow(x, (k) => new Float32Array(k)); y = grow(y, (k) => new Float32Array(k)); glyph = grow(glyph, (k) => new Uint8Array(k))
    speed = grow(speed, (k) => new Float32Array(k)); age = grow(age, (k) => new Float32Array(k)); life = grow(life, (k) => new Float32Array(k))
    flipIn = grow(flipIn, (k) => new Float32Array(k))
    for (let i = keep; i < count; i += 1) spawn(i, true)
    // Digits left outside a smaller box come back inside
    for (let i = 0; i < keep; i += 1) if (x[i]! > w || y[i]! > h) spawn(i, true)
    n = count
    cols = Math.ceil(w / FLOW_CELL) + 2; rows = Math.ceil(h / FLOW_CELL) + 2
    gridU = new Float32Array(cols * rows); gridV = new Float32Array(cols * rows)
  }

  // Curl of a noise potential: divergence-free, so digits neither bunch up nor thin out
  const potential = (px: number, py: number, t: number) => {
    const u = px * NOISE_SCALE + t * 0.018, v = py * NOISE_SCALE - t * 0.011
    return noise(u, v) + 0.5 * noise(u * 2.3 + 11.7, v * 2.3 - 4.2)
  }
  // The slow part of the flow (noise and the wandering vortices) lives on the grid; only the
  // cursor and the swirls are added per digit, so a step costs one bilinear sample per digit
  const refreshGrid = (t: number) => {
    const e = 6
    const wandering = wanderingVortices(w, h, t)
    for (let j = 0; j < rows; j += 1) for (let i = 0; i < cols; i += 1) {
      const px = (i - 0.5) * FLOW_CELL, py = (j - 0.5) * FLOW_CELL
      const dpdy = (potential(px, py + e, t) - potential(px, py - e, t)) / (2 * e)
      const dpdx = (potential(px + e, py, t) - potential(px - e, py, t)) / (2 * e)
      let u = dpdy * BASE_FLOW / NOISE_SCALE * 0.9, v = -dpdx * BASE_FLOW / NOISE_SCALE * 0.9
      for (const vortex of wandering) { const [a, b] = vortexVelocity(vortex, px, py); u += a; v += b }
      gridU[j * cols + i] = u
      gridV[j * cols + i] = v
    }
  }
  const sampleGrid = (px: number, py: number): [number, number] => {
    const gx = Math.min(cols - 1.001, Math.max(0, px / FLOW_CELL + 0.5)), gy = Math.min(rows - 1.001, Math.max(0, py / FLOW_CELL + 0.5))
    const i = Math.floor(gx), j = Math.floor(gy), fx = gx - i, fy = gy - j
    const k = j * cols + i
    const u = (gridU[k]! * (1 - fx) + gridU[k + 1]! * fx) * (1 - fy) + (gridU[k + cols]! * (1 - fx) + gridU[k + cols + 1]! * fx) * fy
    const v = (gridV[k]! * (1 - fx) + gridV[k + 1]! * fx) * (1 - fy) + (gridV[k + cols]! * (1 - fx) + gridV[k + cols + 1]! * fx) * fy
    return [u, v]
  }
  const vortices = (inputs: BinaryInputs): Vortex[] => {
    const list: Vortex[] = []
    if (inputs.cursor && inputs.cursor.strength > 0.01) list.push({ x: inputs.cursor.x, y: inputs.cursor.y, strength: tuning.cursorStrength * inputs.cursor.strength, core: tuning.cursorCore, reach: tuning.cursorReach })
    for (const s of inputs.swirls) {
      if (s.age < 0 || s.age >= SWIRL_SECONDS) continue
      const fade = 1 - s.age / SWIRL_SECONDS
      // One swirl that widens as it travels out from the composer
      if (tuning.swirl > 0) list.push({ x: s.x, y: s.y, strength: 9000 * tuning.swirl * fade, core: 60 + s.age * 160, reach: 160 + s.age * 320 })
    }
    return list
  }
  const velocityWith = (list: Vortex[], px: number, py: number, scale: number): [number, number] => {
    let [u, v] = sampleGrid(px, py)
    for (const vortex of list) { const [a, b] = vortexVelocity(vortex, px, py); u += a; v += b }
    return [u * scale, v * scale]
  }

  resize(width, height, count)

  return {
    get count() { return n },
    get x() { return x }, get y() { return y }, get glyph() { return glyph }, get speed() { return speed },
    get age() { return age }, get life() { return life }, get flips() { return flips },
    resize,
    velocity(px, py, inputs) { refreshGrid(inputs.time); return velocityWith(vortices(inputs), px, py, inputs.speed) },
    step(dt, inputs) {
      refreshGrid(inputs.time)
      const list = vortices(inputs)
      const margin = 24, scale = inputs.speed, maxX = cols - 1.001, maxY = rows - 1.001
      // The hot loop: no allocations, the grid sample inlined
      for (let i = 0; i < n; i += 1) {
        const px = x[i]!, py = y[i]!
        let gx = px / FLOW_CELL + 0.5, gy = py / FLOW_CELL + 0.5
        gx = gx < 0 ? 0 : gx > maxX ? maxX : gx; gy = gy < 0 ? 0 : gy > maxY ? maxY : gy
        const ci = gx | 0, cj = gy | 0, fx = gx - ci, fy = gy - cj, k = cj * cols + ci
        let u = (gridU[k]! * (1 - fx) + gridU[k + 1]! * fx) * (1 - fy) + (gridU[k + cols]! * (1 - fx) + gridU[k + cols + 1]! * fx) * fy
        let v = (gridV[k]! * (1 - fx) + gridV[k + 1]! * fx) * (1 - fy) + (gridV[k + cols]! * (1 - fx) + gridV[k + cols + 1]! * fx) * fy
        for (let m = 0; m < list.length; m += 1) {
          const vortex = list[m]!
          const dx = px - vortex.x, dy = py - vortex.y, r2 = dx * dx + dy * dy
          if (r2 < 1e-6 || r2 > 9 * vortex.reach * vortex.reach) continue
          const swirl = (vortex.strength / r2) * (1 - Math.exp(-r2 / (vortex.core * vortex.core))) * Math.exp(-r2 / (vortex.reach * vortex.reach))
          u -= dy * swirl; v += dx * swirl
        }
        u *= scale; v *= scale
        x[i] = px + u * dt; y[i] = py + v * dt
        speed[i] = Math.sqrt(u * u + v * v)
        age[i] = age[i]! + dt
        flipIn[i] = flipIn[i]! - dt
        if (flipIn[i]! <= 0) { glyph[i] = glyph[i] ? 0 : 1; flipIn[i] = nextFlip(); flips += 1 }
        if (age[i]! >= life[i]! || x[i]! < -margin || y[i]! < -margin || x[i]! > w + margin || y[i]! > h + margin) spawn(i, false)
      }
    },
  }
}

/** Brightness of one digit: faster currents glow a little; new and old digits fade in and out. */
export function glyphAlpha(speed: number, age: number, life: number, base: number, boost: number): number {
  const fast = Math.min(1, speed / 90)
  const fadeIn = Math.min(1, age / 0.8), fadeOut = Math.min(1, (life - age) / 0.8)
  return Math.max(0, (base + boost * fast) * Math.max(0, Math.min(fadeIn, fadeOut)))
}

/** Share of the pattern left under the message column: low enough that muted text keeps WCAG AA even on a digit's own pixels. */
export const COLUMN_INSIDE = 0.08

/** How much of the pattern shows at x: barely any under the message column, so text stays as readable as without it. */
export function columnFactor(x: number, column: { left: number; right: number } | null, inside = COLUMN_INSIDE, edge = 64): number {
  // A soft fade at the column edges also when nothing is left inside
  if (!column) return 1
  if (x <= column.left - edge || x >= column.right + edge) return 1
  if (x >= column.left && x <= column.right) return inside
  const d = x < column.left ? column.left - x : x - column.right
  const t = d / edge
  return inside + (1 - inside) * t * t * (3 - 2 * t)
}

/** WCAG contrast of text over the background with a digit of `alpha` in `ink` on top (worst case: the digit's own pixels). */
export function contrastOver(text: readonly number[], background: readonly number[], ink: readonly number[], alpha: number): number {
  const mix = background.map((c, i) => c * (1 - alpha) + ink[i]! * alpha)
  const lum = (rgb: readonly number[]) => {
    const [r, g, b] = rgb.map((c) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 })
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
  }
  const a = lum(text), b = lum(mix)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}
