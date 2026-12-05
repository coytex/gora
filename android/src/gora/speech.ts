import {useCallback, useEffect, useRef, useState} from 'react';

import type {ChatView} from './contracts';
import {tts, type TtsSettings} from './voice';
import {isRunning} from './chat';

/**
 * 2.0.0-beta.8: speaks the hub's answer while it streams. Complete sentences are cut from `view.streamText`, cleaned of
 * markdown / code / links / emoji and queued to Android TextToSpeech one by one; the rest is spoken when the run ends.
 * Speaking is armed per turn (`arm()` right before a voice transcript is sent) or by the «always» setting.
 */

const ABBREVIATIONS = new Set(['т', 'д', 'е', 'п', 'н', 'э', 'г', 'гг', 'ул', 'им', 'руб', 'коп', 'тыс', 'млн', 'млрд', 'др', 'пр', 'см', 'рис', 'стр', 'напр', 'англ', 'нем', 'франц', 'проф', 'доц', 'акад', 'св', 'ср', 'мин', 'сек', 'чел', 'обл', 'просп', 'пер', 'кв', 'тел', 'etc', 'vs', 'mr', 'mrs', 'dr', 'no', 'ок']);
const EMOJI = /[\p{Extended_Pictographic}‍️⃣]/gu;

const VOICE_DISPLAY_OPEN = '<display>', VOICE_DISPLAY_CLOSE = '</display>';
/** Spoken part limit of a voice reply (server VOICE_SPEAK_MAX_CHARS). */
export const VOICE_SPEAK_MAX_CHARS = 300;
const SENTENCE = /[^.!?…]+(?:[.!?…]+["»”)]*|$)/g;
function leadingSentences(text: string, count: number): {text: string; complete: boolean} {
  const sentences = (text.match(SENTENCE) ?? []).map(sentence => sentence.trim()).filter(Boolean);
  const complete = sentences.filter(sentence => /[.!?…]["»”)]*$/.test(sentence));
  const taken = complete.slice(0, count);
  return {text: taken.join(' '), complete: taken.length >= count};
}
function capSpeech(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[,;:\s]+$/, '')}.`;
}
/**
 * 2.0.0-beta.13/14 voice answers (add-voice-module, ported 1:1 from the server's src/shared/device-context.ts): the spoken text first,
 * then optionally `<display>…markdown for the screen…</display>`. While streaming, a trailing partial «<disp…» is held back.
 * Overflow guard: a reply over `maxSpeakChars` without a display block speaks only its first two sentences and shows everything.
 */
export function splitVoiceReply(text: string, options: {maxSpeakChars?: number} = {}): {speak: string; display: string | null; speakComplete: boolean} {
  const max = options.maxSpeakChars ?? VOICE_SPEAK_MAX_CHARS;
  const open = text.indexOf(VOICE_DISPLAY_OPEN);
  if (open < 0) {
    const tail = text.lastIndexOf('<');
    const pending = (tail >= 0 && VOICE_DISPLAY_OPEN.startsWith(text.slice(tail)) ? text.slice(0, tail) : text).trim();
    if (pending.length <= max) return {speak: pending, display: null, speakComplete: false};
    const lead = leadingSentences(pending, 2);
    return {speak: capSpeech(lead.text || pending, max), display: pending, speakComplete: true};
  }
  const rest = text.slice(open + VOICE_DISPLAY_OPEN.length);
  const close = rest.indexOf(VOICE_DISPLAY_CLOSE);
  const display = (close < 0 ? rest : rest.slice(0, close)).trim();
  return {speak: capSpeech(text.slice(0, open).trim(), max), display: display || null, speakComplete: true};
}
/** What a chat bubble shows for an assistant message: the `<display>` block if there is one, else the text without the tags. */
export function displayText(text: string): string {
  // 2.0.0-beta.27: speech tags of lessons (`<repeat>`, `<en>`, `<say>`) never show as raw text in a chat bubble.
  const clean = (value: string) => value.replace(/<\/?(repeat|en|lang|say)\b[^>]*>/giu, '').replace(NONVERBAL, '');
  if (!text.includes(VOICE_DISPLAY_OPEN)) return clean(text);
  // `<display>` holds extra details since english-lesson (the server's voiceBubbleText): the speech, then the details — or the
  // details alone when they already start with the speech (older replies), so nothing shows twice.
  const split = splitVoiceReply(text, {maxSpeakChars: Infinity});
  const speech = clean(split.speak).trim(), display = split.display ? clean(split.display).trim() : '';
  if (!display) return speech;
  const flat = (value: string) => value.replace(/[*_`#>]/gu, '').replace(/\s+/gu, ' ').replace(/[.!?…]+$/u, '').trim().toLowerCase();
  return !speech || flat(display).startsWith(flat(speech)) ? display : `${speech}\n\n${display}`;
}

/** 2.0.0-beta.32: «Живой голос» on OmniVoice reads non-verbal tags ([laughter], [sigh]); they are never shown as text. */
export const NONVERBAL = /\s?\[(laughter|laugh|sigh|breath|cough|surprise-oh|question-ah|confirmation-en|dissatisfaction-hnn|gasp|sniff|cry|chuckle)\]/giu;
const LANG_TAG = /<\/?(repeat|en|lang)\b/iu;
const LANG_TAGS = /<\/?(repeat|en|lang)\b[^>]*>/giu;
/** [speakable], but the language tags survive (they are protected from its «drop every tag» rule). */
export function speakableKeepingLanguage(raw: string): string {
  const kept: string[] = [];
  const masked = raw.replace(LANG_TAGS, tag => `\u0001${kept.push(tag.replace(/\s+/gu, ' ')) - 1}\u0002`);
  return speakable(masked).replace(/\u0001(\d+)\u0002/gu, (_, index: string) => kept[Number(index)] ?? '');
}

/** Plain speakable text of one Markdown fragment. */
export function speakable(raw: string): string {
  return raw
    .replace(/```[\s\S]*?(```|$)/gu, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/gu, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
    .replace(/\bhttps?:\/\/\S+/gu, ' ')
    .replace(/\bgora-asset:\/\/\S+/gu, ' ')
    .replace(/<[^>\n]+>/gu, ' ')
    .replace(/^\s*\|.*\|\s*$/gmu, ' ')
    .replace(/^\s*(---|\*\*\*|___)\s*$/gmu, ' ')
    .replace(/^\s{0,3}#{1,6}\s+/gmu, '')
    .replace(/^\s*>\s?/gmu, '')
    .replace(/^\s*([-*•]|\d+[.)])\s+/gmu, '')
    .replace(/`([^`]*)`/gu, '$1')
    .replace(/(\*\*|__|~~)/gu, '')
    .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s).,!?:;]|$)/gu, '$1$2')
    .replace(/\[\d{1,3}(?:\s*[,;]\s*\d{1,3})*\]/gu, '')
    .replace(EMOJI, '')
    .replace(/\s*\n+\s*/gu, '. ')
    .replace(/\.\s*(?=[.!?…])/gu, '')
    .replace(/\s{2,}/gu, ' ')
    .trim();
}

/** Where the next sentence of `text` (from `from`) ends, or -1. `final` also accepts a boundary at the very end. */
/** Words of the first clause spoken on its own before sentence chunking starts (the server's FIRST_CLAUSE_MAX_WORDS). */
export const FIRST_CLAUSE_MAX_WORDS = 5;

/**
 * 2.0.0-beta.33: port of the server's `speechBoundary` (src/shared/device-context.ts) — where the next TTS chunk of a streaming reply
 * ends (> `from`), or `from` when it isn't ready yet. The first chunk (`from === 0`) is a clause — up to its first `,` `:` `;` `—` with
 * ≥ 2 words before it, or FIRST_CLAUSE_MAX_WORDS words — so OmniVoice starts while the model is still writing; after it whole sentences
 * (or lines). Never inside a lesson language tag (`<en>`, `<lang xx>`, `<repeat>`), a `<…>` tag or code; a trailing «56,» waits (it may be
 * «56,5»); `final` releases the rest. The phone keeps its abbreviation guard («т. е.», «ул.») and the long-run cut.
 */
export function boundary(text: string, from: number, final: boolean): number {
  const inside = (at: number) => {
    let depth = 0;
    for (const m of text.slice(0, at).matchAll(/<(\/?)(en|lang|repeat)\b[^>]*>/giu)) depth += m[1] ? -1 : 1;
    return depth > 0;
  };
  let fenced = (text.slice(0, from).match(/```/gu) ?? []).length % 2 === 1;
  let words = 0, inWord = false;
  for (let i = from; i < text.length; i++) {
    if (text.startsWith('```', i)) {fenced = !fenced; i += 2; continue;}
    if (fenced) continue;
    const ch = text[i];
    if (ch === '<') {const close = text.indexOf('>', i); if (close < 0) return final ? text.length : from; i = close; continue;}
    if (ch === '\n') return i + 1;
    const letter = /[\p{L}\p{N}]/u.test(ch);
    if (letter && !inWord) words++;
    inWord = letter;
    const sentenceEnd = ch === '.' || ch === '!' || ch === '?' || ch === '…';
    const clauseEnd = from === 0 && (ch === ',' || ch === ':' || ch === ';' || ch === '—' || ch === '–');
    const wordLimit = from === 0 && !letter && words >= FIRST_CLAUSE_MAX_WORDS && /\s/u.test(ch);
    if (!sentenceEnd && !clauseEnd && !wordLimit) continue;
    if (inside(i)) continue;
    if (wordLimit && !sentenceEnd && !clauseEnd) return i + 1;
    let end = i;
    while (end + 1 < text.length && /[.!?…"»)”,:;]/u.test(text[end + 1])) end++;
    const next = text[end + 1];
    if (next === undefined) {if (final) return end + 1; continue;}
    if (!/\s/u.test(next)) {i = end; continue;}
    // «т.е.», «2.5», «г.» are not sentence ends: a lowercase letter follows.
    if (ch === '.' && end === i && /^\s+[a-zа-яё]/u.test(text.slice(end + 1, end + 4))) continue;
    if (ch === '.' && end === i) {
      const word = /([\p{L}]+)$/u.exec(text.slice(Math.max(from, i - 12), i))?.[1]?.toLowerCase() ?? '';
      if (word.length === 1 || ABBREVIATIONS.has(word)) {i = end; continue;}   // «т. е.», «ул. Ленина»
    }
    if (clauseEnd && words < 2) continue;   // «Да, …» — too short to speak alone
    return end + 1;
  }
  if (!final && text.length - from > 320) {
    const cut = Math.max(text.lastIndexOf(', ', text.length - 1), text.lastIndexOf('; ', text.length - 1), text.lastIndexOf(' ', text.length - 1));
    if (cut > from + 120) return cut + 1;
  }
  return final ? text.length : from;
}

export type SpokenAnswer = {
  speaking: boolean; level: number;
  /** 2.0.0-beta.24: speech is queued but no sound yet for > 1.2 s (the expressive «Живой голос» takes 6–13 s to start) → «Готовлю голос…». */
  preparing: boolean;
  /** 2.0.0-beta.26: the sentence being spoken right now (plain text), for highlighting it in the transcript. */
  current: string | null;
  /** Mark the next turn as «speak the answer» (voice-started turns). Expires after a minute. */
  arm: () => void;
  /** Stops speech now and mutes the rest of the current answer. */
  stop: () => void;
  /** ⏸ while speaking; ▶ speaks the latest answer again. */
  toggle: () => void;
  /** Whether native speech output exists on this build. */
  available: boolean;
};

/** The English voice for `<repeat>` phrases while voice mode's «Произношение / English» is on (null = off). */

export function useSpokenAnswer(view: ChatView | null, enabled = true): SpokenAnswer {
  const [speaking, setSpeaking] = useState(false), [level, setLevel] = useState(0), [audible, setAudible] = useState(false), [slow, setSlow] = useState(false);
  const settings = useRef<TtsSettings['autoSpeak']>('voice');
  const armed = useRef(0);
  const run = useRef({n: 0, idx: 0, speak: false, voice: false, muted: false, text: '', seq: 0, was: false});
  const active = useRef(new Set<string>()), texts = useRef(new Map<string, string>());
  const [current, setCurrent] = useState<string | null>(null);
  const lastAnswer = useRef('');
  const running = isRunning(view);
  const stream = view?.streamText ?? '';
  const phase = view?.phase;

  useEffect(() => {void tts.settings().then(value => {settings.current = value.autoSpeak;}).catch(() => {});}, []);
  useEffect(() => tts.onEvent(event => {
    const set = active.current;
    if (event.state === 'speaking') {set.add(event.utteranceId); setSpeaking(true); setAudible(true); setCurrent(texts.current.get(event.utteranceId) ?? null); if (typeof event.level === 'number') setLevel(event.level);}
    else if (event.state === 'done' || event.state === 'error') {set.delete(event.utteranceId); texts.current.delete(event.utteranceId); if (!set.size) {setSpeaking(false); setAudible(false); setLevel(0); setCurrent(null);}}
    else {set.clear(); texts.current.clear(); setSpeaking(false); setAudible(false); setLevel(0); setCurrent(null);}
  }), []);
  useEffect(() => () => {void tts.stop();}, []);
  // «Готовлю голос…» only when the first sound is really late (a Piper voice starts well under a second).
  useEffect(() => {
    if (!speaking || audible) {setSlow(false); return;}
    const timer = setTimeout(() => setSlow(true), 1200);
    return () => clearTimeout(timer);
  }, [speaking, audible]);

  const say = useCallback((raw: string, flush = false) => {
    // 2.0.0-beta.25 English practice: the phrase to repeat (`<repeat>…</repeat>`) is spoken by the English voice, the rest as usual.
    // 2.0.0-beta.27: `<en>` / `<en slow>` (lessons) as well as `<repeat>`; `<en slow>` is spoken at the normal rate for now.
    // 2.0.0-beta.30 (language-lessons v3): a sentence with `<en>`, `<lang de>` or `<repeat>` goes to the server whole, tags kept — it
    // speaks each part in that language's voice (the owner voice's gender, `slow` = 0.7) and the rest in the owner's voice, in any engine.
    // Before, the tags were dropped unless lesson mode was on, and the Russian voice read «bad» (the owner's «русский акцент»).
    // The phone's own engine gets the text without tags (SpeechOutput strips them).
    const clean = LANG_TAG.test(raw) ? speakableKeepingLanguage(raw) : speakable(raw);
    if (!clean || !/[\p{L}\p{N}]/u.test(clean.replace(LANG_TAGS, ''))) return;
    const id = `a${run.current.n}:${run.current.seq++}`;
    active.current.add(id); texts.current.set(id, clean.replace(LANG_TAGS, '')); setSpeaking(true);
    void tts.speak(clean, id, flush);
  }, []);

  useEffect(() => {
    const r = run.current;
    if (!enabled || !tts.available()) {r.was = running; return;}
    if (running && !r.was) { // a new answer starts
      r.n++; r.idx = 0; r.seq = 0; r.muted = false; r.text = '';
      const fresh = Date.now() - armed.current < 60000;
      r.speak = settings.current === 'always' || (settings.current === 'voice' && fresh);
      r.voice = fresh;   // a spoken turn: the voice-reply guard applies (first two sentences of an over-long answer)
      if (settings.current === 'never') r.speak = false;
      if (fresh) armed.current = 0;
    }
    if (running) {
      if (stream.length >= r.text.length) r.text = stream;
      if (r.speak && !r.muted) {
        // Only the spoken part: stop at `<display>` (2.0.0-beta.13); a complete spoken part may end without a final period.
        const split = splitVoiceReply(r.text, {maxSpeakChars: r.voice ? VOICE_SPEAK_MAX_CHARS : Infinity}), spoken = split.speak;
        for (let end = boundary(spoken, r.idx, split.speakComplete); end > r.idx; end = boundary(spoken, r.idx, split.speakComplete)) {say(spoken.slice(r.idx, end)); r.idx = end;}
      }
    } else if (r.was) { // the answer is complete
      const done = view?.history.filter(message => message.role !== 'user').slice(-1)[0]?.text ?? '';
      const limit = {maxSpeakChars: r.voice ? VOICE_SPEAK_MAX_CHARS : Infinity};
      const full = splitVoiceReply(done.length >= r.text.length * .8 && done ? done : r.text, limit).speak;
      const streamed = splitVoiceReply(r.text, limit).speak;
      lastAnswer.current = full;
      if (r.speak && !r.muted && phase !== 'cancelled' && phase !== 'failed') {
        // The final text may be longer than the last streamed prefix: continue from the same offset.
        const rest = full.startsWith(streamed.slice(0, Math.min(r.idx, streamed.length))) ? full.slice(r.idx) : '';
        if (rest.trim()) say(rest);
      }
      r.speak = false;
    }
    r.was = running;
  }, [running, stream, enabled, phase, view, say]);

  const stop = useCallback(() => {
    run.current.muted = true; active.current.clear(); setSpeaking(false); setAudible(false); setLevel(0); void tts.stop();
  }, []);
  const arm = useCallback(() => {armed.current = Date.now();}, []);
  const toggle = useCallback(() => {
    if (active.current.size) {stop(); return;}
    const text = lastAnswer.current || run.current.text;
    if (!text) return;
    run.current.n++; run.current.seq = 0; run.current.muted = true;
    void tts.stop();
    let from = 0, first = true;
    for (let end = boundary(text, from, true); end > from; end = boundary(text, from, true)) {say(text.slice(from, end), first); first = false; from = end;}
    if (from < text.length) say(text.slice(from), first);
  }, [say, stop]);

  return {speaking, level, preparing: speaking && !audible && slow, current, arm, stop, toggle, available: tts.available()};
}
