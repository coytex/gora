import type {OpenAICompatibleEndpoint, OpenAICompatibleSave} from '../contracts';
import {plural} from './mcp';

/** C17 «OpenAI-совместимый эндпоинт»: validation, «Локальный» detection and the body of `openaiCompatible.save`. */
export type EndpointDraft = {name: string; baseUrl: string; apiKey: string; keyStored: boolean; enabled: boolean; models: string[]; shown: string[]; defaultModel: string | null};
export const emptyEndpoint = (): EndpointDraft => ({name: '', baseUrl: '', apiKey: '', keyStored: false, enabled: true, models: [], shown: [], defaultModel: null});
export const endpointDraft = (endpoint: OpenAICompatibleEndpoint): EndpointDraft => ({name: endpoint.name, baseUrl: endpoint.baseUrl ?? '', apiKey: '', keyStored: endpoint.hasApiKey, enabled: endpoint.enabled, models: endpoint.models, shown: endpoint.models, defaultModel: endpoint.defaultModel});

/** The server accepts http(s) without credentials, query or fragment. */
export function urlError(text: string): string | undefined {
  const value = text.trim();
  if (!value) return 'Введите адрес';
  let url: URL;
  try {url = new URL(value);} catch {return 'Адрес должен начинаться с https:// или http://';}
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'Адрес должен начинаться с https:// или http://';
  if (url.username || url.password) return 'Уберите логин и пароль из адреса: ключ вводится отдельно';
  if (url.search || url.hash) return 'Уберите всё после знака ? или #';
  return undefined;
}
/** An address on this machine or a private network: «Модель работает на вашем сервере». */
export function isPrivateHost(text: string): boolean {
  const match = /^https?:\/\/(?:[^@/]*@)?(\[[^\]]+\]|[^:/?#]+)/i.exec(text.trim());
  if (!match) return false;
  const host = match[1].toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host === '::1' || host === 'host.docker.internal') return true;
  const parts = host.split('.').map(Number);
  if (parts.length === 4 && parts.every(part => Number.isInteger(part) && part >= 0 && part <= 255)) {
    const [a, b] = parts;
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
  }
  return /^f[cd][0-9a-f]{2}:/i.test(host);
}
export const endpointKind = (endpoint: {baseUrl?: string}) => endpoint.baseUrl ? (isPrivateHost(endpoint.baseUrl) ? 'Локальный' : 'Облако') : null;
export const endpointRowLine = (endpoint: OpenAICompatibleEndpoint) => {
  if (!endpoint.enabled) return 'Выключен';
  const models = `${endpoint.models.length} ${plural(endpoint.models.length, 'модель', 'модели', 'моделей')}`;
  const kind = endpointKind(endpoint);
  return kind ? `${kind} · ${models}` : models;
};
export const endpointValid = (draft: EndpointDraft) => !!draft.name.trim() && !urlError(draft.baseUrl);
export const endpointChanged = (draft: EndpointDraft, base: EndpointDraft) => JSON.stringify({...draft, apiKey: draft.apiKey ? 1 : 0}) !== JSON.stringify({...base, apiKey: 0});
/** A key leaves once, only when typed; the model lists leave only when they were fetched. */
export function toSave(draft: EndpointDraft, id?: string, fetched = false): OpenAICompatibleSave {
  const shown = draft.shown.filter(model => draft.models.includes(model));
  const dflt = draft.defaultModel && shown.includes(draft.defaultModel) ? draft.defaultModel : shown[0] ?? null;
  return {...(id ? {id} : {}), name: draft.name.trim(), baseUrl: draft.baseUrl.trim(), ...(draft.apiKey.trim() ? {apiKey: draft.apiKey.trim()} : {}), enabled: draft.enabled, ...(fetched || draft.models.length ? {models: shown, defaultModel: dflt} : {})};
}
export const toggleModel = (draft: EndpointDraft, model: string): EndpointDraft => {
  const shown = draft.shown.includes(model) ? draft.shown.filter(item => item !== model) : [...draft.shown, model];
  return {...draft, shown, defaultModel: draft.defaultModel === model && !shown.includes(model) ? shown[0] ?? null : draft.defaultModel ?? shown[0] ?? null};
};
