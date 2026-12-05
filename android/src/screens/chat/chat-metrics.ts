/** One set of numbers for the agent window (spec «Окно агента»): the composer, the header, the feed and the cards share them. */
export const CHAT = {
  gutter: 16,            // the feed's side padding
  composerMargin: 12,    // side margin of the composer card (Главная too)
  composerGap: 8,        // gap under the card (plus the dock / keyboard)
  composerRadius: 28,
  composerMinH: 104,     // one line of the field plus the bottom row
  composerCompactH: 52,  // Главная: one row, a pill
  fieldMaxH: 168,        // about six lines of 24
  btn: 40,               // round buttons of the composer and the header
  pillH: 40,
  bodySize: 17, bodyLine: 26, paraGap: 14,
  userRadius: 22, userMaxW: '80%',
  cardRadius: 18, cardPad: 16, pillBtnH: 44,
  fadeH: 28,             // soft edge under the header and over the composer
  scrollBtn: 44,
  headerH: 56,
  separator: 20,         // between messages
} as const;

/** `#RRGGBB` / `#RGB` as `rgba(...)` with the given alpha; anything else comes back unchanged (there is no gradient library, so edges are stacked strips). */
export function withAlpha(color: string, alpha: number): string {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/iu.exec(color.trim())?.[1];
  if (!hex) return color;
  const full = hex.length === 3 ? hex.split('').map(ch => ch + ch).join('') : hex;
  const channel = (at: number) => parseInt(full.slice(at, at + 2), 16);
  return `rgba(${channel(0)},${channel(2)},${channel(4)},${alpha})`;
}

/** Alphas of the four 7 dp strips of a fade, from the solid side to the clear side. */
export const FADE_STEPS = [1, .75, .45, .15] as const;
