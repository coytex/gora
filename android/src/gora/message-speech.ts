import {useEffect, useState} from 'react';
import {tts, type TtsEvent} from './voice';
import {displayText, speakable} from './speech';

/**
 * «Озвучить» in the message menu (A18): one message read aloud by the phone's speech engine. While it speaks, the mini-player over the
 * composer says «Озвучивание · Остановить» (D47's rule: the way to stop must not need the menu again). One message at a time; a new one
 * replaces the old. The native engine has no pause, so the player has only «Остановить».
 */
export type Speaking = {messageId: string; utteranceId: string; state: 'starting' | 'speaking'} | null;
let current: Speaking = null;
const listeners = new Set<(value: Speaking) => void>();
const publish = (next: Speaking) => {current = next; listeners.forEach(listener => listener(next));};
let unsubscribe: (() => void) | null = null, count = 0;
const ensure = () => {
  if (unsubscribe) return;
  unsubscribe = tts.onEvent((event: TtsEvent) => {
    if (!current || event.utteranceId !== current.utteranceId) return;
    if (event.state === 'speaking') publish({...current, state: 'speaking'});
    else if (event.state === 'done' || event.state === 'stopped' || event.state === 'idle' || event.state === 'error') publish(null);
  });
};

/** The plain words of a message: no Markdown, no code, no links (the voice answer's `<display>` part is not read twice). */
export const speechText = (markdown: string): string => speakable(displayText(markdown));
export const canSpeak = () => tts.available();

export const messageSpeech = {
  get: () => current,
  speak(messageId: string, markdown: string): boolean {
    const text = speechText(markdown);
    if (!text || !tts.available()) return false;
    ensure();
    const utteranceId = `msg-${messageId}-${++count}`;
    publish({messageId, utteranceId, state: 'starting'});
    void Promise.resolve(tts.speak(text, utteranceId, true)).catch(() => publish(null));
    return true;
  },
  stop() {if (current) {publish(null);} void Promise.resolve(tts.stop()).catch(() => {});},
  /** Test hook. */
  reset() {publish(null); unsubscribe?.(); unsubscribe = null;},
};

export function useMessageSpeech(): Speaking {
  const [value, setValue] = useState<Speaking>(current);
  useEffect(() => {listeners.add(setValue); setValue(current); return () => {listeners.delete(setValue);};}, []);
  return value;
}
