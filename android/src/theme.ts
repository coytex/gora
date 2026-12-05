import {Appearance, AppState, NativeModules} from 'react-native';
/** Design tokens shared by every native screen. Light is «Чернила»: a warm-neutral paper white with near-black ink. */
const light = {
  bg: '#FBFAF8',
  surface: '#FBFAF8',
  surfaceAlt: '#F4F2EF',
  tinted: '#F4F2EF',
  sunken: '#EAE8E4',
  ink: '#0C0C0D',
  text: '#46453F',
  muted: '#6A6862',
  subtle: '#8F8D87',
  line: '#E7E4DF',
  lineStrong: '#D5D2CC',
  accent: '#0034FF',
  accentPressed: '#0029CC',
  accentSoft: '#F0F2FF',
  accentInk: '#0029CC',
  danger: '#C8281E',
  dangerSoft: '#FBEEEC',
  success: '#16803C',
  successSoft: '#EBF5EE',
  warning: '#A04A06',
  warningSoft: '#FBF3E6',
  info: '#0034FF',
  infoSoft: '#F0F2FF',
  overlay: 'rgba(12,12,13,0.45)',
  inverse: '#FBFAF8',
  inkPressed: '#000000',
  toast: '#18181A',
  toastInk: '#F7F7F5',
  toastAccent: '#8AB4FF',
  toastDanger: '#FF9EA1',
  toastSuccess: '#7EE2A8',
  toastNeutral: '#C4C4C0',
  onAccent: '#FFFFFF',
  bubbleIn: '#F4F2EF',
};

/** «Чернила» (owner 2026-11-20): near-black ink ground with soft off-white text and graphite surfaces; Gora blue lifted so it reads on black, with dark labels on blue fills. */
const dark: typeof light = {
  bg: '#0E0E10',
  surface: '#0E0E10',
  surfaceAlt: '#17171A',
  tinted: '#17171A',
  sunken: '#202024',
  ink: '#EDEDEF',
  text: '#B6B6BC',
  muted: '#8E8E95',
  subtle: '#7A7A82',
  line: '#2B2B30',
  lineStrong: '#3A3A41',
  accent: '#5F7FFF',
  accentPressed: '#7F98FF',
  accentSoft: '#14182C',
  accentInk: '#B4C2FF',
  danger: '#EF5A5F',
  dangerSoft: '#2A1618',
  success: '#4CC38A',
  successSoft: '#12241D',
  warning: '#E0A43A',
  warningSoft: '#2A2212',
  info: '#5F7FFF',
  infoSoft: '#14182C',
  overlay: 'rgba(0,0,0,0.7)',
  inverse: '#0E0E10',
  inkPressed: '#FFFFFF',
  toast: '#26262B',
  toastInk: '#F7F7F5',
  toastAccent: '#9DB8FF',
  toastDanger: '#FF9EA1',
  toastSuccess: '#7EE2A8',
  toastNeutral: '#C4C4CC',
  onAccent: '#08080A',
  bubbleIn: '#1E1E22',
};
export type ThemePreference = 'system' | 'light' | 'dark';
/** Resolved once per JS start: StyleSheets are created at import time, so a theme switch reloads the UI. */
function resolveScheme(): 'light' | 'dark' {
  let preference: ThemePreference = 'system';
  try {const constants = (NativeModules.GoraNative?.getConstants?.() || NativeModules.GoraNative) as {themePreference?: ThemePreference} | undefined; if (constants?.themePreference) preference = constants.themePreference;} catch {/* preview/tests */}
  try {const stored = (globalThis as {localStorage?: {getItem(key: string): string | null}}).localStorage?.getItem('gora-theme') as ThemePreference | null; if (stored) preference = stored;} catch {/* not a browser */}
  themePreference = preference;
  if (preference === 'light' || preference === 'dark') return preference;
  return Appearance.getColorScheme() === 'dark' ? 'dark' : 'light';
}
export let themePreference: ThemePreference = 'system';
export const scheme = resolveScheme();
export const isDark = scheme === 'dark';
export const palette = isDark ? dark : light;
// Edge-to-edge: the status-bar and navigation-bar areas show the native window, which must be exactly the app canvas (a #101317 strip under a #202226 app was visible).
try {(NativeModules.GoraNative as {setCanvasColor?: (color: string, dark: boolean) => void} | undefined)?.setCanvasColor?.(palette.bg, isDark);} catch {/* preview/tests */}
/**
 * The palette is fixed per JS start (StyleSheets are built at import): when the system scheme no longer matches — it
 * flipped while Gora ran in the background, or the assistant overlay started the runtime earlier — rebuild the UI.
 */
export function followSystemTheme(reload: () => void): () => void {
  const check = () => {if (themePreference === 'system' && (Appearance.getColorScheme() === 'dark') !== isDark) reload();};
  check();
  const scheme = Appearance.addChangeListener(check);
  const resume = AppState.addEventListener('change', state => {if (state === 'active') check();});
  return () => {scheme.remove(); resume.remove();};
}


export const space = {xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24, xxxl: 32};
export const radius = {sm: 6, md: 8, lg: 12, xl: 18, xxl: 18, pill: 999};

export const type = {
  /** The serif face is only for large page titles; everything else is the system sans. */
  largeTitle: {fontFamily: 'serif', fontSize: 28, lineHeight: 34, fontWeight: '700' as const, letterSpacing: -0.3},
  title: {fontSize: 22, lineHeight: 28, fontWeight: '700' as const, letterSpacing: -0.3},
  headline: {fontSize: 17, lineHeight: 22, fontWeight: '600' as const, letterSpacing: -0.2},
  body: {fontSize: 16, lineHeight: 22, fontWeight: '400' as const},
  bodyStrong: {fontSize: 16, lineHeight: 22, fontWeight: '600' as const},
  subhead: {fontSize: 14, lineHeight: 19, fontWeight: '400' as const},
  caption: {fontSize: 12, lineHeight: 16, fontWeight: '500' as const},
  overline: {fontSize: 12, lineHeight: 16, fontWeight: '600' as const},
};

export const shadow = {
  card: {},
  raised: {boxShadow: '0px 8px 24px rgba(9,9,11,0.10)'},
  fab: {boxShadow: '0px 4px 12px rgba(9,9,11,0.22)'},
};

// One accent, zinc neutrals: there are no module colours (area D ОП-2). A glyph that used to sit on a tint is muted ink on the quiet surface.
export type ModuleTint = {fg: string; bg: string};
export const neutral: ModuleTint = {fg: palette.muted, bg: palette.surfaceAlt};
