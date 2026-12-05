/**
 * The native seams of the third part of Настройки for the browser preview: the updater of the app (C53), the wake-word setting and the
 * lock-screen credential that «Ассистент без разблокировки» (C49) reads. The screen id picks the situation (`updates-available`,
 * `updates-downloading`, `updates-ready`, `updates-unsupported`, `updates-error`, `security-locked-off`, `security-locked-wait`,
 * `security-locked-unsupported`). Everything is in memory and fictional.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
const screen = new URLSearchParams(globalThis.location?.search ?? '').get('screen') || 'home';
const minutes = (n: number) => Date.now() - n * 60_000;
const OFFER = {version: "2.0.0-beta.49", build: 49, size: 29_360_128, publishedAt: new Date(minutes(60 * 30)).toISOString(), notesRu: ['Настройки: устройства, журнал доступа, доступ ИИ к Mac', 'Обновления приложения и сервера на отдельных страницах', 'Исправлена блокировка после долгого фона'], notesEn: []};
let update: Record<string, any> = {state: 'upToDate', progress: 0, error: null, currentVersion: '2.0.0-beta.48', currentBuild: 481, product: 'android-arm64', available: null, skipped: false, lastCheck: minutes(5), auto: true, wifiOnly: true, channel: 'stable', justUpdated: null, canInstall: true};
if (/updates-available|about-update|updates-error|settings-about-update/.test(screen)) update = {...update, state: 'available', available: OFFER};
if (/updates-downloading/.test(screen)) update = {...update, state: 'downloading', progress: .42, available: OFFER};
if (/updates-ready/.test(screen)) update = {...update, state: 'ready', available: OFFER};
if (/updates-unsupported/.test(screen)) update = {...update, state: 'unsupported', canInstall: false};
if (/updates-error/.test(screen)) update = {...update, error: 'UPDATE_SIGNATURE_BAD'};
const text = () => JSON.stringify(update);

let wake: Record<string, any> = {enabled: false, phrase: 'Окей, Гора', sensitivity: .5, onlyCharging: false, onlyUnlocked: /locked-off/.test(screen), model: 'missing', progress: 0, running: false, paused: 'disabled', error: null};
const locked = () => JSON.stringify({supported: !/locked-unsupported/.test(screen), enabled: !wake.onlyUnlocked, provisioned: !/locked-wait/.test(screen), stale: false, available: !wake.onlyUnlocked && !/locked-wait|locked-unsupported/.test(screen)});

export const serverNative = {
  updateStatus: async () => text(),
  updateCheck: async () => {update = {...update, lastCheck: Date.now()}; return text();},
  updateDownload: async () => {update = {...update, state: 'downloading', progress: .1}; return text();},
  updateCancel: async () => {update = {...update, state: 'available', progress: 0};},
  updateInstall: async () => {update = {...update, state: 'installing'}; return text();},
  updateCanInstall: async () => true,
  updateOpenInstallSettings: async () => true,
  updateSetPrefs: async (json: string) => {update = {...update, ...JSON.parse(json)}; return text();},
  updateSkip: async () => text(),
  updateAck: async () => {},
  wakeStatus: async () => JSON.stringify(wake),
  wakeSetSettings: async (json: string) => {wake = {...wake, ...JSON.parse(json)}; return JSON.stringify(wake);},
  lockedStatus: async () => locked(),
};
