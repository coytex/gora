import {useCallback, useEffect, useRef, useState} from 'react';
import {PermissionsAndroid, Platform} from 'react-native';
import {assistant, type VoiceEvent} from '../../gora/assistant';
import {voiceInput} from '../../gora/voice';
import {Native} from '../../native';

/**
 * 2.0.0-beta.13 one microphone utterance for a composer or the overlay. Tap = `auto` (the phone detects the end of the
 * sentence), press-and-hold = `hold` (release recognises). `onFinal(text, send)`: `send` is false when the text is too short
 * or «Подтверждать перед отправкой» is on — the caller then puts it into the input with an «Отправить» action.
 * Voice events are handled only for an utterance this hook started, so several mounted composers never react to one another.
 */
export const VOICE_HINTS: Record<string, string> = {
  MIC_PERMISSION_DENIED: 'Разрешите микрофон, чтобы говорить с Gora.',
  SPEECH_UNAVAILABLE: 'Распознавание речи недоступно — проверьте настройки голоса или напишите текстом.',
};
export const voiceHint = (code: string) => VOICE_HINTS[code] ?? 'Не расслышал — попробуйте ещё раз.';
/** Nothing worth sending: noise, a cut-off syllable. */
export const tooShort = (text: string) => text.trim().length < 2;

/** RECORD_AUDIO: checks, and asks when `ask`. Always true off Android (web preview). */
export async function ensureMicrophone(ask = true): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  if (await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO)) return true;
  return ask && await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO) === PermissionsAndroid.RESULTS.GRANTED;
}

export type VoiceCapture = {
  /** idle → listening (speech / partials) → processing → idle. */
  state: 'idle' | 'listening' | 'processing';
  listening: boolean; processing: boolean; holding: boolean; level: number;
  /** The live partial transcript of the current utterance. */
  partial: string;
  /** The last recognised text (for «Исправить» after the user edits it). */
  recognised: string;
  hint: string;
  /** Tap: start an auto utterance, or discard the running one. */
  toggle: () => void;
  /** Press-and-hold: start recording until `release()`. */
  hold: () => void;
  release: () => void;
  stop: () => void;
  clearHint: () => void;
  /** Spread onto the microphone Pressable: tap toggles, long press holds, release finishes. */
  pressProps: {onPress: () => void; onLongPress: () => void; onPressOut: () => void; delayLongPress: number};
};

export function useVoiceCapture({onFinal, enabled = true}: {onFinal: (text: string, send: boolean) => void; enabled?: boolean}): VoiceCapture {
  const [state, setState] = useState<VoiceCapture['state']>('idle'), [level, setLevel] = useState(0), [partial, setPartial] = useState(''), [hint, setHint] = useState('');
  const [holding, setHolding] = useState(false), [recognised, setRecognised] = useState('');
  const mine = useRef(false), hold = useRef(false), confirm = useRef(false), handler = useRef(onFinal); handler.current = onFinal;
  useEffect(() => {if (voiceInput.available()) void voiceInput.settings().then(value => {confirm.current = value.confirm;}).catch(() => {});}, []);

  const begin = useCallback(async (mode: 'auto' | 'hold') => {
    if (!(await ensureMicrophone(true))) {setHint(VOICE_HINTS.MIC_PERMISSION_DENIED); return;}
    if (voiceInput.available()) void voiceInput.settings().then(value => {confirm.current = value.confirm;}).catch(() => {});
    mine.current = true; hold.current = mode === 'hold'; setHolding(mode === 'hold');
    setHint(''); setPartial(''); setState('listening'); Native.haptic(mode === 'hold' ? 'longPress' : 'toggle');
    void assistant.listen('ru-RU', {mode});
  }, []);
  const stop = useCallback(() => {
    if (mine.current) void assistant.stopListening();
    mine.current = false; hold.current = false; setHolding(false); setState('idle'); setPartial(''); setLevel(0);
  }, []);
  const toggle = useCallback(() => {if (state !== 'idle') stop(); else if (enabled) void begin('auto');}, [state, stop, begin, enabled]);
  const holdStart = useCallback(() => {if (!enabled) return; if (mine.current) void assistant.stopListening(); void begin('hold');}, [begin, enabled]);
  const release = useCallback(() => {
    if (!hold.current) return;
    hold.current = false; setHolding(false); setState('processing');
    void assistant.finishListening();
  }, []);

  useEffect(() => assistant.onVoice((event: VoiceEvent) => {
    if (!mine.current) return;
    if (event.state === 'level') {setLevel(event.level); return;}
    if (event.state === 'bargeIn' || event.state === 'speech') return;
    if (event.state === 'listening') {setState('listening'); return;}
    if (event.state === 'partial') {setPartial(event.text); return;}
    if (event.state === 'processing') {setState('processing'); return;}
    // final | end | error close the utterance.
    mine.current = false; hold.current = false; setHolding(false); setState('idle'); setLevel(0); setPartial('');
    if (event.state === 'final') {
      const text = event.text.trim();
      if (!text) {setHint(voiceHint('')); return;}
      setRecognised(text); handler.current(text, !confirm.current && !tooShort(text));
    } else if (event.state === 'error') setHint(voiceHint(event.text));
    else setHint(voiceHint(''));
  }), []);
  useEffect(() => () => {if (mine.current) void assistant.stopListening();}, []);

  return {
    state, listening: state === 'listening', processing: state === 'processing', holding, level, partial, recognised, hint,
    toggle, hold: holdStart, release, stop, clearHint: () => setHint(''),
    pressProps: {onPress: toggle, onLongPress: holdStart, onPressOut: release, delayLongPress: 280},
  };
}
