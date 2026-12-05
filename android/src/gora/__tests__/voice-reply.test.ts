import {boundary, displayText, speakableKeepingLanguage, splitVoiceReply} from '../speech';

describe('splitVoiceReply (2.0.0-beta.13 voice answers)', () => {
  it('speaks only the text before <display> and shows the block', () => {
    const reply = 'Завтра в девять у тебя встреча с банком.\n<display>**Завтра**\n- 09:00 банк\n- 12:00 обед</display>';
    expect(splitVoiceReply(reply)).toEqual({speak: 'Завтра в девять у тебя встреча с банком.', display: '**Завтра**\n- 09:00 банк\n- 12:00 обед', speakComplete: true});
    expect(displayText(reply)).toBe('Завтра в девять у тебя встреча с банком.\n\n**Завтра**\n- 09:00 банк\n- 12:00 обед');
    expect(displayText('Готово.<display>Готово. Подробности ниже.</display>')).toBe('Готово. Подробности ниже.');
  });
  it('holds back a partial «<disp» while streaming', () => {
    expect(splitVoiceReply('Готово. <disp')).toEqual({speak: 'Готово.', display: null, speakComplete: false});
    expect(splitVoiceReply('Готово. <display>- пун')).toEqual({speak: 'Готово.', display: '- пун', speakComplete: true});
  });
  it('an over-long reply without <display> speaks two sentences and shows everything (server guard, 2.0.0-beta.14)', () => {
    const long = 'Первое предложение про задачи. Второе предложение про сроки. ' + 'Третье длинное предложение с подробностями по каждой позиции. '.repeat(6);
    const split = splitVoiceReply(long);
    expect(split.speak).toBe('Первое предложение про задачи. Второе предложение про сроки.');
    expect(split.display).toBe(long.trim());
    expect(split.speakComplete).toBe(true);
    expect(splitVoiceReply(long, {maxSpeakChars: Infinity}).speak).toBe(long.trim());
    expect(displayText(long)).toBe(long);
    expect(splitVoiceReply('Коротко.<display>' + 'x'.repeat(10) + '</display>').speak).toBe('Коротко.');
  });
  it('a reply without a split is shown and spoken as is', () => {
    expect(splitVoiceReply('Сейчас 13:03.')).toEqual({speak: 'Сейчас 13:03.', display: null, speakComplete: false});
    expect(displayText('Сейчас **13:03**.')).toBe('Сейчас **13:03**.');
    expect(displayText('Готово.<display></display>')).toBe('Готово.');
    expect(displayText('Скажи: <repeat>Sit, it, is</repeat> и <en slow>think</en>')).toBe('Скажи: Sit, it, is и think');
  });
});

describe('language tags in speech (2.0.0-beta.30)', () => {
  it('keeps the language tags for the server voices and drops the rest of the markup', () => {
    expect(speakableKeepingLanguage('**Скажите** <lang de slow>Guten  Tag</lang> и [ссылка](https://x.y) <en>bad</en>')).toBe('Скажите <lang de slow>Guten Tag</lang> и ссылка <en>bad</en>');
  });
  it('shows no language tags in a chat bubble', () => {
    expect(displayText('Скажи <lang de>Hallo</lang>')).toBe('Скажи Hallo');
  });
});

describe('OmniVoice non-verbal tags (2.0.0-beta.32)', () => {
  it('never shows [laughter]/[sigh] in a bubble but keeps them for the voice', () => {
    expect(displayText('Ну ты даёшь [laughter] правда. [sigh] [Surprise-oh]')).toBe('Ну ты даёшь правда.');
    expect(speakableKeepingLanguage('Ха [laughter] <en>yes</en>')).toContain('[laughter]');
  });
});

describe('streaming speech chunks (2.0.0-beta.33, the server\'s speechBoundary)', () => {
  const chunks = (text: string) => {
    const out: string[] = [];
    let at = 0;
    for (let end = boundary(text, at, true); end > at; end = boundary(text, at, true)) {out.push(text.slice(at, end).trim()); at = end;}
    return out;
  };
  it('the first chunk is a short clause, then sentences', () => {
    expect(chunks('Пятьдесят шесть, если точно. Семь на восемь — это пятьдесят шесть.')).toEqual(['Пятьдесят шесть,', 'если точно.', 'Семь на восемь — это пятьдесят шесть.']);
    expect(chunks('Завтра у тебя встреча с врачом в девять утра и потом обед.')[0]).toBe('Завтра у тебя встреча с');
    expect(chunks('Да, конечно. Готово.')).toEqual(['Да, конечно.', 'Готово.']);
  });
  it('while streaming: waits for the boundary, never splits a language tag', () => {
    expect(boundary('Пятьдесят шесть', 0, false)).toBe(0);
    expect(boundary('Пятьдесят шесть,', 0, false)).toBe(0);
    expect(boundary('Пятьдесят шесть, е', 0, false)).toBe('Пятьдесят шесть,'.length);
    expect(chunks('Скажи <en>Hello, my dear friend. How</en> теперь.')).toEqual(['Скажи <en>Hello, my dear friend. How</en>', 'теперь.']);
  });
  it('keeps the phone\'s abbreviation guard', () => {
    expect(chunks('Это было вчера. Встреча на ул. Ленина в девять.')).toEqual(['Это было вчера.', 'Встреча на ул. Ленина в девять.']);
  });
});
