import {explainWord, overallLabel, parsePronunciation, repeatPhrase, scoreTone, speechParts, stripRepeat} from '../pronunciation';

/** Shapes from english-pronunciation-api.md (live sidecar sample «sink» → target «think»). */
const SINK = {
  text: 'sink', pronunciationId: 'pr_abc', pronunciationError: null, reference: 'think', referenceSource: 'target', heardIpa: 's ɪ ŋ k', expectedIpa: 'θ ɪ ŋ k',
  alignment: [{word: 'think', expected: 'θɪŋk', heard: 'sɪŋk', score: 72, phones: [{p: 'θ', heard: 's', score: 0, op: 'sub'}, {p: 'ɪ', heard: 'ɪ', score: 98, op: 'ok'}, {p: 'ŋ', heard: 'ŋ', score: 95, op: 'ok'}, {p: 'k', heard: 'k', score: 99, op: 'ok'}]}],
  errors: [{word: 'think', op: 'sub', expected: 'θ', heard: 's', kind: 'th', hint: 'th в «think» звучит как /s/ — кончик языка между зубами'}],
  overall: {score: 72, accuracy: .72, phones: 4, errors: 1},
};

describe('pronunciation', () => {
  it('parses the server answer defensively', () => {
    const result = parsePronunciation(SINK)!;
    expect(result.pronunciationId).toBe('pr_abc');
    expect(result.referenceSource).toBe('target');
    expect(result.alignment[0].score).toBe(72);
    expect(result.overall).toEqual({score: 72, errors: 1});
    expect(parsePronunciation({text: 'x', alignment: [{word: 'a', score: 140}, {nope: 1}], overall: 'bad'})).toMatchObject({alignment: [{word: 'a', score: 100}], overall: null});
    expect(parsePronunciation(null)).toBeNull();
  });

  it('colours by the API thresholds', () => {
    expect([scoreTone(94), scoreTone(85), scoreTone(84), scoreTone(60), scoreTone(59)]).toEqual(['good', 'good', 'fair', 'fair', 'bad']);
    expect(overallLabel(95)).toBe('Отлично');
    expect(overallLabel(25)).toBe('Ещё раз');
  });

  it('explains a tapped word in plain Russian: th → s', () => {
    const result = parsePronunciation(SINK)!;
    const text = explainWord(result.alignment[0], result.errors);
    expect(text.title).toBe('«think» — 72 из 100');
    expect(text.lines[0]).toBe('th → s: нужно th (как в think), слышно с');
    expect(text.hint).toContain('кончик языка');
    expect(explainWord({word: 'very', score: 53, phones: [{p: 'v', heard: 'w', op: 'sub'}, {p: 'd', op: 'del'}]}, []).lines).toEqual(['v → w: нужно в, слышно w (губы трубочкой)', 'пропущено: d (д)']);
    // Live server answer for «Wery well» → target «Very well» (beta.25 QA): v→w and ɛ→ɜː.
    expect(explainWord({word: 'Very', score: 40, phones: [{p: 'v', heard: 'w', op: 'sub'}, {p: 'ɛ', heard: 'ɜː', op: 'sub'}]}, [{word: 'Very', hint: '/v/ звучит как /w/ — верхние зубы касаются нижней губы'}]))
      .toEqual({title: '«Very» — 40 из 100', lines: ['v → w: нужно в, слышно w (губы трубочкой)', 'ɛ → ɜː: нужно э, слышно «ё» без «й» (bird), долгое'], hint: '/v/ звучит как /w/ — верхние зубы касаются нижней губы'});
    expect(explainWord({word: 'good', score: 96, phones: [{p: 'g', heard: 'g', op: 'ok'}]}, []).lines).toEqual(['Звуки на месте.']);
  });

  it('finds the phrase to repeat and splits speech by voice', () => {
    const answer = 'Почти! Звук th. Скажите ещё раз: <repeat>I think so</repeat>';
    expect(repeatPhrase(answer)).toBe('I think so');
    expect(repeatPhrase('без повтора')).toBeNull();
    expect(speechParts(answer)).toEqual([{text: 'Почти! Звук th. Скажите ещё раз:', english: false}, {text: 'I think so', english: true}]);
    expect(speechParts('<repeat>Very well</repeat> — и ещё раз.')).toEqual([{text: 'Very well', english: true}, {text: '— и ещё раз.', english: false}]);
    expect(stripRepeat('Скажите: <repeat>three</repeat>')).toBe('Скажите: three');
  });
});

describe('partial attempts (language-lessons v3.1)', () => {
  it('keeps `said` and explains an unsaid word as «не сказано»', () => {
    const {parsePronunciation, explainWord} = jest.requireActual('../pronunciation');
    const result = parsePronunciation({alignment: [{word: 'Guten', score: 91, said: true}, {word: 'Anna', score: 0, said: false}], overall: {score: 88, errors: 0}});
    expect(result.alignment.map((word: {said?: boolean}) => word.said)).toEqual([true, false]);
    expect(explainWord(result.alignment[1], []).title).toBe('«Anna» — не сказано');
  });
});
