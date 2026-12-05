import {allAnswered, answerFor, back, buildPayload, canBack, canNext, goTo, initStepper, isAnswered, isLast, next, optionView, setOwn, togglePick, toolQuestions} from '../question-stepper';
import type {QuestionItem} from '../tool-steps';

const single: QuestionItem = {question: 'Какой формат?', header: 'Формат', multi: false, options: [{label: 'Относительно (Recommended)', description: 'пять минут назад'}, {label: 'Датой'}]};
const multi: QuestionItem = {question: 'Что показать?', header: 'Строка', multi: true, options: [{label: 'Статус'}, {label: 'Модель'}, {label: 'Токены'}]};
const qs = [single, multi];

describe('stepper navigation', () => {
  it('starts on the first question, nothing answered, no way back', () => {
    const state = initStepper(qs);
    expect(state.step).toBe(0); expect(canBack(state)).toBe(false); expect(canNext(state)).toBe(false); expect(allAnswered(state)).toBe(false);
  });
  it('«Дальше» needs the current answer; back is free; it never leaves the range', () => {
    let state = initStepper(qs);
    expect(next(state).step).toBe(0);
    state = togglePick(state, 0, 'Датой', false);
    expect(canNext(state)).toBe(true);
    state = next(state);
    expect(state.step).toBe(1); expect(isLast(state)).toBe(true); expect(canNext(state)).toBe(false); expect(canBack(state)).toBe(true);
    expect(back(state).step).toBe(0); expect(back(back(state)).step).toBe(0);
    expect(goTo(state, 9).step).toBe(1); expect(goTo(state, -4).step).toBe(0);
  });
  it('answers made on one step survive going back and forth', () => {
    let state = togglePick(initStepper(qs), 0, 'Датой', false);
    state = next(state); state = togglePick(state, 1, 'Статус', true); state = back(state);
    expect(state.picked).toEqual([['Датой'], ['Статус']]);
  });
});

describe('selection', () => {
  it('single select keeps one option; a new tap replaces it', () => {
    let state = togglePick(initStepper(qs), 0, 'Датой', false);
    state = togglePick(state, 0, 'Относительно (Recommended)', false);
    expect(state.picked[0]).toEqual(['Относительно (Recommended)']);
  });
  it('multi select toggles each option on and off', () => {
    let state = initStepper(qs);
    state = togglePick(state, 1, 'Статус', true); state = togglePick(state, 1, 'Токены', true);
    expect(state.picked[1]).toEqual(['Статус', 'Токены']);
    state = togglePick(state, 1, 'Статус', true);
    expect(state.picked[1]).toEqual(['Токены']);
  });
  it('a recommended label is shown without the mark; the sent label stays whole', () => {
    expect(optionView('Относительно (Recommended)')).toEqual({title: 'Относительно', recommended: true});
    expect(optionView('Датой (Рекомендуется)')).toEqual({title: 'Датой', recommended: true});
    expect(optionView('Обычный')).toEqual({title: 'Обычный', recommended: false});
    expect(optionView('(Recommended)')).toEqual({title: '(Recommended)', recommended: false});
  });
});

describe('free text', () => {
  it('own text answers a single-select question and drops the option; picking an option drops the text', () => {
    let state = togglePick(initStepper(qs), 0, 'Датой', false);
    state = setOwn(state, 0, 'Только в среду', false);
    expect(state.picked[0]).toEqual([]); expect(isAnswered(state, 0)).toBe(true);
    state = togglePick(state, 0, 'Датой', false);
    expect(state.own[0]).toBe('');
  });
  it('for a multi-select question own text goes with the options', () => {
    let state = togglePick(initStepper(qs), 1, 'Статус', true);
    state = setOwn(state, 1, ' Цена ', true);
    expect(state.picked[1]).toEqual(['Статус']); expect(answerFor(state, 1)).toBe('Статус, Other: Цена');
  });
  it('blank own text is not an answer', () => {
    expect(isAnswered(setOwn(initStepper(qs), 0, '   ', false), 0)).toBe(false);
  });
});

describe('submit payload', () => {
  it('one question: the text is the answer itself, answers are keyed by question text', () => {
    const state = togglePick(initStepper([single]), 0, 'Датой', false);
    expect(buildPayload([single], state)).toEqual({text: 'Датой', answers: {'Какой формат?': 'Датой'}, questions: [single]});
  });
  it('a free answer is «Other: …» in answers and the plain text in the message', () => {
    const state = setOwn(initStepper([single]), 0, 'Только в среду', false);
    const payload = buildPayload([single], state);
    expect(payload.answers).toEqual({'Какой формат?': 'Other: Только в среду'}); expect(payload.text).toBe('Только в среду');
  });
  it('several questions: «Заголовок: ответ» lines, multi joined by commas', () => {
    let state = togglePick(initStepper(qs), 0, 'Датой', false);
    state = togglePick(togglePick(next(state), 1, 'Статус', true), 1, 'Модель', true);
    expect(allAnswered(state)).toBe(true);
    const payload = buildPayload(qs, state);
    expect(payload.text).toBe('Формат: Датой\nСтрока: Статус, Модель');
    expect(payload.answers).toEqual({'Какой формат?': 'Датой', 'Что показать?': 'Статус, Модель'});
  });
  it('not all answered: the last step does not allow sending', () => {
    const state = next(togglePick(initStepper(qs), 0, 'Датой', false));
    expect(allAnswered(state)).toBe(false);
  });
  it('questions go back to the engine in the tool shape', () => {
    expect(toolQuestions([multi])).toEqual([{question: 'Что показать?', header: 'Строка', multiSelect: true, options: [{label: 'Статус'}, {label: 'Модель'}, {label: 'Токены'}]}]);
  });
});
