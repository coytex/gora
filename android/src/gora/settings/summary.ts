import type {MacStatus} from '../mac';
import {clockText} from '../mac';
import type {QuietHours} from '../waiting-native';
import {plural} from './mcp';
import type {SystemStatus} from '../contracts';
import {memoryWarning} from './status';

/**
 * The live lines under the eight groups of C00 (and the rows of the group pages). Pure functions of what was read, so that every
 * wording is tested; a line carries no secret and sounds like a warning only for a real problem (`tone`).
 */
export type Tone = 'muted' | 'warning' | 'danger';
export type Line = {text: string; tone: Tone};
const line = (text: string, tone: Tone = 'muted'): Line => ({text, tone});

export function serverLine(input: {linkOk: boolean; devices: number | null; status?: SystemStatus | null}): Line {
  if (!input.linkOk) return line('Нет связи');
  const n = input.devices, status = input.status;
  // The server's own state (`system.status`) speaks only when something is worth a word: short memory, or runs in progress.
  if (status && memoryWarning(status.memory)) return line('Сервер на связи · мало памяти', 'warning');
  const parts = ['Сервер на связи', n ? `${n} ${plural(n, 'устройство', 'устройства', 'устройств')}` : '', status?.runs?.active ? `${status.runs.active} в работе` : ''].filter(Boolean);
  return line(parts.join(' · '));
}
const PROVIDER_NAMES: Record<string, string> = {'claude-code': 'Claude', codex: 'Codex', kimi: 'Kimi', cursor: 'Cursor', openrouter: 'OpenRouter'};
export const providerName = (id: string) => PROVIDER_NAMES[id] ?? null;
/** «Opus» out of «Claude Opus 4.1»: the family is what a person remembers. */
export const shortModelName = (name: string) => name.replace(/^Claude\s+/i, '').replace(/(?:\s+v?\d+(?:[.\-]\d+)*)+$/, '').trim() || name;
export function modelsLine(input: {connected: string[]; defaultName: string | null}): Line {
  if (!input.connected.length) return line('Нет подключённых моделей', 'warning');
  const names = input.connected.slice(0, 3).join(', ');
  return line(input.defaultName ? `${names} · по умолчанию ${input.defaultName}` : names);
}
export function behaviorLine(input: {mode: 'agent' | 'plan'; limit: number | null}): Line {
  const mode = `Режим: ${input.mode === 'plan' ? 'план' : 'агент'}`;
  return line(input.limit ? `${mode} · ${input.limit} ${input.limit === 1 ? 'параллельная' : 'параллельных'}` : mode);
}
export function extensionsLine(input: {mcp: number | null; skills: number | null; agents: number | null}): Line {
  const parts = [input.mcp !== null ? `MCP ${input.mcp}` : '', input.skills !== null ? `навыки ${input.skills}` : '', input.agents !== null ? `агенты ${input.agents}` : ''].filter(Boolean);
  return line(parts.join(' · '));
}
export function voiceLine(input: {voice: string | null; wake: boolean | null}): Line {
  const parts = [input.voice ? `Голос ${input.voice}` : '', input.wake === null ? '' : `«Окей, Гора» ${input.wake ? 'вкл' : 'выкл'}`].filter(Boolean);
  return line(parts.join(' · '));
}
export function notificationsLine(input: {push: boolean | null; quiet: QuietHours | null}): Line {
  const parts = [input.push === null ? '' : `Push ${input.push ? 'вкл' : 'выкл'}`, input.quiet?.enabled ? 'ночью тихо' : ''].filter(Boolean);
  return line(parts.join(' · '));
}
export const THEME_LABELS = {system: 'Системная тема', light: 'Светлая тема', dark: 'Тёмная тема'} as const;
export const LOCALE_LABELS = {ru: 'Русский', en: 'English'} as const;
export const appearanceLine = (input: {theme: keyof typeof THEME_LABELS; locale: keyof typeof LOCALE_LABELS | null}) => line(input.locale ? `${THEME_LABELS[input.theme]} · ${LOCALE_LABELS[input.locale]}` : THEME_LABELS[input.theme]);
/** «Mac выкл» / «Mac подключён до 18:40»; for a role without the Mac section: the assistant without unlocking. */
export function securityLine(input: {mac: MacStatus | null | undefined; macVisible: boolean; locked: boolean | null}, now = Date.now()): Line | null {
  if (input.macVisible) {
    const devices = input.mac?.devices ?? [], on = devices.find(device => device.connected && device.mode === 'standing');
    if (on) return line(on.deadlineAt ? `Mac подключён до ${clockText(on.deadlineAt, now)}` : 'Mac подключён');
    if (devices.some(device => device.connected && device.mode === 'on-request')) return line('Mac подключён · по запросу');
    return line('Mac выкл');
  }
  return input.locked === null ? null : line(`Ассистент без разблокировки ${input.locked ? 'вкл' : 'выкл'}`);
}
export const aboutLine = (input: {version: string; updateAvailable: boolean}) => line(`${input.version || '–'}${input.updateAvailable ? ' · обновление доступно' : ''}`, input.updateAvailable ? 'muted' : 'muted');

/** The row of a page with its subtitle by a state: «…» while unknown, a calm sentence when it could not be read. */
export const UNREADABLE = 'Не удалось прочитать';
