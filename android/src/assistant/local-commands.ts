/**
 * 2.0.0-beta.9 lock-screen assistant: simple phone commands understood and executed on the phone itself — no server, no
 * session, no unlock (like the system assistants). Anything not recognised here needs the server and therefore a device unlock.
 * Only safe, non-private actions are listed: calls, alarms, timers, flashlight, DND, media, volume, navigation, time/date.
 */
export type LocalStep = {action: string; [key: string]: unknown};
export type LocalCommand =
  | {kind: 'call'; queries: string[]; spoken: string}
  | {kind: 'action'; input: LocalStep}
  | {kind: 'say'; text: string};

const clean = (text: string) => text.toLowerCase().replace(/ё/gu, 'е').replace(/[.,!?«»"]/gu, ' ').replace(/\s+/gu, ' ').trim();
const NUM: Record<string, number> = {
  ноль: 0, один: 1, одну: 1, одна: 1, два: 2, две: 2, три: 3, четыре: 4, пять: 5, шесть: 6, семь: 7, восемь: 8, девять: 9, десять: 10,
  одиннадцать: 11, двенадцать: 12, тринадцать: 13, четырнадцать: 14, пятнадцать: 15, шестнадцать: 16, семнадцать: 17, восемнадцать: 18,
  девятнадцать: 19, двадцать: 20, тридцать: 30, сорок: 40, пятьдесят: 50, полчаса: 30,
};
/** «7», «07:30», «7 30», «семь тридцать», «двадцать пять». */
function numbers(text: string): number[] {
  const out: number[] = [];
  const tokens = text.replace(/(\d{1,2})[:.](\d{2})/gu, '$1 $2').split(' ');
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (/^\d+$/u.test(token)) {out.push(Number(token)); continue;}
    if (token in NUM) {
      let value = NUM[token];
      const next = tokens[i + 1];
      if (value >= 20 && next && next in NUM && NUM[next] < 10) {value += NUM[next]; i++;}
      out.push(value);
    }
  }
  return out;
}
function clock(text: string): {hour: number; minute: number} | null {
  const [h, m = 0] = numbers(text.replace(/^.*?\bна\b/u, ''));
  if (h === undefined || h > 23 || m > 59) return null;
  let hour = h;
  if (/вечера|дня/u.test(text) && hour < 12) hour += 12;
  if (/ночи/u.test(text) && hour === 12) hour = 0;
  return {hour, minute: /половин/u.test(text) && m === 0 ? 30 : m};
}
/** Name forms to try for a contact: as said, then nominative guesses for the dative («маме» → «мама», «Артёму» → «Артём»). */
export function nameVariants(raw: string): string[] {
  const name = raw.trim();
  const out = [name];
  const words = name.split(' ');
  const last = words[words.length - 1];
  const stem = (word: string) => [
    word.replace(/е$/u, 'а'), word.replace(/е$/u, 'я'), word.replace(/у$/u, ''), word.replace(/ю$/u, 'й'), word.replace(/ю$/u, 'ь'), word.replace(/и$/u, 'ь'),
  ];
  for (const form of stem(last)) if (form !== last) out.push([...words.slice(0, -1), form].join(' '));
  return [...new Set(out)].filter(Boolean);
}

export function parseLocal(input: string, now = new Date()): LocalCommand | null {
  const text = clean(input);
  if (!text) return null;
  let match = /^(?:позвони|набери|вызови|позвонить|звони)(?: мне)? (.+)$/u.exec(text);
  if (match) {
    const who = match[1].replace(/^(?:на номер|номер)\s*/u, '').trim();
    const digits = who.replace(/[^\d+]/gu, '');
    if (digits.length >= 5 && !/[а-я]/u.test(who)) return {kind: 'action', input: {action: 'phone.call', number: digits}};
    return {kind: 'call', queries: nameVariants(who), spoken: who};
  }
  if (/будильник/u.test(text)) {
    const time = clock(text);
    if (/(удали|отмени|убери|сотри|выключи|отключи)/u.test(text)) return time ? {kind: 'action', input: {action: 'alarms.delete', ...time}} : null;
    if (/(постав|заведи|установи|разбуди|создай|добавь|включи)/u.test(text) && time) return {kind: 'action', input: {action: 'alarms.set', ...time}};
    return null;
  }
  if ((match = /^разбуди(?: меня)? (?:в|на) (.+)$/u.exec(text))) {const time = clock(`на ${match[1]}`); if (time) return {kind: 'action', input: {action: 'alarms.set', ...time}};}
  if (/таймер/u.test(text)) {
    if (/(отмени|выключи|останови|убери|удали)/u.test(text)) return {kind: 'action', input: {action: 'timers.cancel'}};
    const [value = /полчаса/u.test(text) ? 30 : NaN] = numbers(text);
    if (!Number.isFinite(value)) return null;
    const unit = /час/u.test(text) && !/полчаса/u.test(text) ? 3600 : /секунд/u.test(text) ? 1 : 60;
    return {kind: 'action', input: {action: 'timers.set', seconds: value * unit}};
  }
  if (/фонар/u.test(text)) return {kind: 'action', input: {action: 'flashlight', on: !/(выключи|отключи|погаси|убери)/u.test(text)}};
  if (/не беспокоить/u.test(text)) return {kind: 'action', input: {action: 'dnd', on: !/(выключи|отключи|убери)/u.test(text)}};
  if (/^(?:пауза|поставь на паузу|останови музыку|стоп музыка|выключи музыку)$/u.test(text)) return {kind: 'action', input: {action: 'media.control', command: 'pause'}};
  if (/^(?:играй|продолжи|включи музыку|воспроизведи)$/u.test(text)) return {kind: 'action', input: {action: 'media.control', command: 'play'}};
  if (/^(?:следующ\S* (?:трек|песн\S*)|дальше|переключи песню)$/u.test(text)) return {kind: 'action', input: {action: 'media.control', command: 'next'}};
  if (/^(?:предыдущ\S* (?:трек|песн\S*)|назад)$/u.test(text)) return {kind: 'action', input: {action: 'media.control', command: 'prev'}};
  if ((match = /громкост\S* (?:на )?(\d{1,3})/u.exec(text))) return {kind: 'action', input: {action: 'volume.set', level: Math.min(100, Number(match[1]))}};
  if ((match = /^(?:построй маршрут|маршрут|проложи маршрут|поехали|навигаци\S*|как доехать) (?:до |в |к |на )?(.+)$/u.exec(text))) return {kind: 'action', input: {action: 'navigation.start', destination: match[1]}};
  if (/^(?:сколько (?:сейчас )?времени|который час|сколько время)$/u.test(text)) return {kind: 'say', text: `Сейчас ${now.toLocaleTimeString('ru-RU', {hour: '2-digit', minute: '2-digit'})}.`};
  if (/^(?:какое (?:сегодня )?число|какой (?:сегодня )?день|какая (?:сегодня )?дата)$/u.test(text)) return {kind: 'say', text: `Сегодня ${now.toLocaleDateString('ru-RU', {weekday: 'long', day: 'numeric', month: 'long'})}.`};
  return null;
}
