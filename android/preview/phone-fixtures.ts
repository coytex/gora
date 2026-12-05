import {ApiError} from '../src/gora/contracts/errors';

/**
 * The server side of «Голос и ассистент» for the browser preview: `voice.settings` and the keys (never returned), the owner's cloned voices
 * and the dictionary. The screen id picks the situation (`clones-empty`, `clones-full`, `vocab-missing`, `vocab-error`, `voice-server-nokeys`);
 * writes change the lists. All names are fictional.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;
type Handler = (input: Row) => unknown;
const screen = new URLSearchParams(globalThis.location?.search ?? '').get('screen') || '';
const is = (pattern: RegExp) => pattern.test(screen);
const minutes = (n: number) => Date.now() - n * 60000;

let settings: Row = {asrEngine: 'auto', ttsEngine: 'auto', voice: null, speed: 1, ttsInstructions: null, elevenLabsModel: 'eleven_flash_v2_5', localUrl: null, localAsrModel: null, localTtsModel: null, emotiveUrl: 'http://gora-omnivoice:8000'};
const keys: Record<string, boolean> = is(/nokeys/) ? {openai: false, groq: false, deepgram: false, elevenlabs: false, yandex: false, yandexFolderId: false}
  : {openai: true, groq: false, deepgram: true, elevenlabs: true, yandex: false, yandexFolderId: false};
const view = () => {
  const asr = (engine: string) => engine === 'openai' ? keys.openai : engine === 'groq' ? keys.groq : engine === 'deepgram' ? keys.deepgram : engine === 'elevenlabs' ? keys.elevenlabs : true;
  const tts = (engine: string) => engine === 'openai' ? keys.openai : engine === 'yandex' ? keys.yandex && keys.yandexFolderId : engine === 'elevenlabs' ? keys.elevenlabs : true;
  const asrOrder = ['deepgram', 'elevenlabs', 'openai', 'groq', 'local'], ttsOrder = ['elevenlabs', 'openai', 'yandex', 'local', 'emotive'];
  return {
    settings, keys: {...keys}, asr: asrOrder.map(engine => ({engine, configured: asr(engine) && (engine !== 'local' || !!settings.localUrl || true)})),
    tts: ttsOrder.map(engine => ({engine, configured: tts(engine)})),
    activeAsr: asrOrder.find(asr) ?? null, activeTts: ttsOrder.find(tts) ?? null,
  };
};

const clones: Row[] = is(/clones-empty|voice-group-viewer/) ? [] : is(/clones-full/)
  ? Array.from({length: 10}, (_, index) => ({id: `clone-${index + 1}`, name: index ? `Голос ${index + 1}` : 'Мой голос', voice: `clone-${index + 1}`, createdAt: minutes(60 * (index + 1)), durationSec: 18 + index}))
  : [{id: 'clone-1', name: 'Мой голос', voice: 'clone-1', createdAt: minutes(5000), durationSec: 24}, {id: 'clone-2', name: 'Голос сына', voice: 'clone-2', createdAt: minutes(900), durationSec: 19}];

const words: Row[] = [
  {id: 'u1', term: 'Гора', aliases: ['гара', 'кора'], source: 'user'}, {id: 'u2', term: 'Кубернетес', aliases: ['кубер нетис'], source: 'user'}, {id: 'u3', term: 'Мартынов', source: 'user'},
  {id: 'auto:d1', term: 'Анна Смирнова', source: 'dossier'}, {id: 'auto:d2', term: 'Игорь Волков', source: 'dossier'}, {id: 'auto:p1', term: 'Gora Mobile', source: 'projects'}, {id: 'auto:p2', term: 'Сайт студии', source: 'projects'},
  {id: 'auto:b1', term: 'Релиз 2.0', source: 'boards'}, {id: 'auto:h1', term: 'Зарядка', source: 'habits'},
];
let nextWord = 10;
const closed = (): never => {throw new ApiError('RPC_ERROR');};

export const phoneHandlers: Record<string, Handler> = {
  'voice.settings': () => {if (is(/voice-server-error/)) closed(); return view();},
  'voice.updateSettings': input => {settings = {...settings, ...input}; return view();},
  'voice.setKey': input => {keys[input.provider] = !!String(input.value).trim(); return view();},
  'voice.clones.list': () => {if (is(/clones-error/)) closed(); return clones;},
  'voice.clones.rename': input => {const found = clones.find(item => item.id === input.id); if (found) found.name = input.name; return {clone: found};},
  'voice.clones.delete': input => {const at = clones.findIndex(item => item.id === input.id); if (at >= 0) clones.splice(at, 1); return {ok: true};},
  'voice.vocabulary.list': () => {
    if (is(/vocab-missing/)) throw new ApiError('PROCEDURE_MISSING');
    if (is(/vocab-error/)) closed();
    return is(/vocab-empty|voice-group-viewer/) ? [] : words;
  },
  'voice.vocabulary.add': input => {
    const existing = words.find(item => item.source === 'user' && item.term.toLowerCase() === String(input.term).toLowerCase());
    if (existing) {existing.aliases = [...new Set([...(existing.aliases ?? []), ...(input.aliases ?? [])])]; return existing;}
    const item = {id: `u${nextWord++}`, term: input.term, aliases: input.aliases ?? [], source: 'user'}; words.push(item); return item;
  },
  'voice.vocabulary.remove': input => {const at = words.findIndex(item => item.id === input.id); if (at >= 0) words.splice(at, 1); return {removed: at >= 0};},
};
