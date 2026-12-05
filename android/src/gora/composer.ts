/**
 * The one round button at the right of a chat's composer, as a pure rule: while the assistant works and nothing is typed it is the
 * stop button (a filled square, in the place of «Отправить»); with text (or files) it sends (queued behind the answer while one runs);
 * empty and idle it is the microphone when voice is there, else a grey disabled send.
 */
export type ComposerAction = 'stop' | 'send' | 'mic' | 'idle';
export function composerAction({running, hasPayload, voiceReady, capturing = false}: {running: boolean; hasPayload: boolean; voiceReady: boolean; capturing?: boolean}): ComposerAction {
  if (capturing) return 'mic';
  if (hasPayload) return 'send';
  if (running) return 'stop';
  return voiceReady ? 'mic' : 'idle';
}

/** «12 с», «2 мин», «1 ч 05 мин»: how long the agent has been working, in words. */
export function elapsedText(seconds: number): string {
  if (seconds < 60) return `${Math.max(0, Math.floor(seconds))} с`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes} мин` : `${Math.floor(minutes / 60)} ч ${String(minutes % 60).padStart(2, '0')} мин`;
}
/** The thin status line above the composer: «Работает · 2 мин · Читает файл App.tsx». */
export const workingLine = (seconds: number, detail?: string | null): string => ['Работает', elapsedText(seconds), detail?.trim() || ''].filter(Boolean).join(' · ');
