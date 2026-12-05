import {Easing} from 'react-native';

/**
 * Gora's motion vocabulary in one place (inventory-motion.md §3). Components take presets by name and never write an inline
 * `damping`, `stiffness`, `duration` or a magic distance: `__tests__/motion-tokens.test.ts` fails when one appears elsewhere.
 * The spring numbers are the web presets converted to RN's stiffness/damping/mass (mass 1), a starting point to tune on a device.
 */
const REST = {restDisplacementThreshold: .002, restSpeedThreshold: .02} as const;

/** RN `Animated.spring` configs (native driver). `smooth` never overshoots: it is for big surfaces (sheets, panels). */
export const springs = {
  /** finger down / up on any pressable (120 ms, no bounce) */
  press: {stiffness: 700, damping: 52, mass: 1, ...REST},
  /** indicators, toggles, chips, check marks, badge count (180 ms, little bounce) */
  snap: {stiffness: 420, damping: 35, mass: 1, ...REST},
  /** panels, reveal, layout, sheet content (240 ms, clamped) */
  smooth: {stiffness: 300, damping: 34.6, mass: 1, overshootClamping: true, ...REST},
  /** something arrives or succeeds: toast icon, check, new dot (320 ms, visible bounce) */
  pop: {stiffness: 300, damping: 22, mass: 1, ...REST},
  /** one shape becomes another: dock pill to expanded (420 ms) */
  morph: {stiffness: 220, damping: 24, mass: 1, ...REST},
  /** a dragged thing returns or lands: sheet release, swipe (360 ms) */
  release: {stiffness: 260, damping: 24, mass: 1, ...REST},
} as const;
export type SpringPreset = keyof typeof springs;

export const ease = {
  /** enters and fades in */
  out: Easing.bezier(.22, 1, .36, 1),
  /** a route or sheet slide that must be a tween */
  sheet: Easing.bezier(.32, .72, 0, 1),
  /** exits */
  in: Easing.bezier(.4, 0, 1, 1),
  /** colour and opacity state changes */
  standard: Easing.bezier(.4, 0, .2, 1),
};

export const duration = {
  /** press fades, dot colour */ d1: 120,
  /** fade in, content swap */ d2: 180,
  /** reveals, toast in */ d3: 240,
  /** route enter */ d4: 300,
  /** every animation under Reduce motion: opacity only, linear */ reduced: 120,
} as const;
/** An exit takes 70% of the enter: toast out 126 ms, sheet out 160 ms. */
export const exitOf = (enterMs: number) => Math.round(enterMs * .7);

/** Tweens by name: `{duration, easing}` for `Animated.timing`. */
export const tweens = {
  fade: {duration: duration.d2, easing: ease.out},
  reveal: {duration: duration.d3, easing: ease.out},
  state: {duration: duration.d1, easing: ease.standard},
  route: {duration: duration.d4, easing: ease.sheet},
  routeExit: {duration: 200, easing: ease.in},
  /** a sheet leaves in 160 ms (its enter is about 230) */
  sheetExit: {duration: 160, easing: ease.in},
  toastExit: {duration: exitOf(duration.d2), easing: ease.in},
} as const;
export type TweenPreset = keyof typeof tweens;

export const amount = {
  /** Button, Card, a row used as a card */ pressScale: .98,
  /** IconButton, Chip, tab icon */ tapScale: .94,
  /** the floating FAB keeps the deeper dip */ fabScale: .92,
  /** panels that grow out of a trigger */ scaleFrom: .96,
  /** entering row, toast, bubble (12 at most) */ rise: 8,
  /** inside a sheet */ riseSmall: 6,
  /** the label that appears under the active tab */ riseTab: 4,
  /** the floating pill arrives from this far below */ riseDock: 12,
  /** toast enter distance */ toastRise: 16,
  /** toast exit distance */ toastFall: 8,
  /** between rows of the first reveal */ stagger: 40,
  /** only this many rows stagger, the rest appear together */ staggerRows: 8,
  /** keyframes for a wrong code, and nothing else */ shake: [0, -6, 6, -3, 3, 0] as readonly number[],
  /** sheets give a little when pulled up, amount-like controls give nothing */ dragElastic: .18,
  /** how long a freshly arrived row flashes accentSoft */ flashMs: 600,
} as const;

/** Toast lifetimes (ms): plain, with «Отменить», and an error. */
export const toastMs = {plain: 2600, action: 6000, error: 6000} as const;

/** Skeleton pulse: calm, never half transparent. */
export const skeleton = {low: .55, high: 1, period: 900, rest: .85} as const;

/** The ring around a working dot (§5.9): scale 1 to 2.2 while fading .35 to 0, then a pause. */
export const workingDot = {size: 7, ringScale: 2.2, ringOpacity: .35, period: 1600, pause: 400} as const;

/** Sizes and distances shared by every screen (ui.tsx `tokens`). */
export const metrics = {
  /** the smallest tap target */ hit: 44,
  /** the side gutter */ gutter: 16,
  /** height of the floating «Агенты в работе» pill, added to the bottom padding of a scrolling tab while it shows */ dockInset: 52,
  /** the bar's height (icons 52 plus 4 + 4 padding) */ tabBar: 60,
  /** the bottom bar's labels do not grow past this */ labelScale: 1.15,
  /** the narrowest phone the layout is checked on */ narrow: 320,
  /** the avatar circle in a root's header (its tap area is `hit`) */ avatar: 32,
  /** the floating pill: its height, and the width it shrinks to (mark and number) under a large font */ pill: 46,
} as const;
