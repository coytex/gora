import type {QuestionItem} from './tool-steps';

/**
 * The state of the one-question-at-a-time card. Pure: the component only renders it, the tests drive it.
 * `picked`: the options chosen per question; `own`: the «Свой ответ» text per question. A single-select question keeps either an option
 * or the own text (the last touched wins); a multi-select one keeps its options and the own text together.
 */
export type StepperState = {step: number; picked: string[][]; own: string[]};
export type QuestionPayload = {
  /** the answer as a plain message (the path when the run is gone or the server cannot take a structured answer) */
  text: string;
  /** question text → answer, the shape the engine waits for (a free answer is «Other: …», like on the desktop) */
  answers: Record<string, string>;
  questions: QuestionItem[];
};

export const initStepper = (questions: QuestionItem[]): StepperState => ({step: 0, picked: questions.map(() => []), own: questions.map(() => '')});

const patch = <T,>(list: T[], index: number, value: T): T[] => list.map((item, i) => i === index ? value : item);

export function togglePick(state: StepperState, q: number, label: string, multi: boolean): StepperState {
  const current = state.picked[q] ?? [];
  const next = multi ? (current.includes(label) ? current.filter(item => item !== label) : [...current, label]) : [label];
  return {...state, picked: patch(state.picked, q, next), own: multi ? state.own : patch(state.own, q, '')};
}
export function setOwn(state: StepperState, q: number, text: string, multi: boolean): StepperState {
  return {...state, own: patch(state.own, q, text), picked: !multi && text.trim() ? patch(state.picked, q, []) : state.picked};
}
export const isAnswered = (state: StepperState, q: number): boolean => (state.picked[q]?.length ?? 0) > 0 || !!state.own[q]?.trim();
export const allAnswered = (state: StepperState): boolean => state.picked.every((_, q) => isAnswered(state, q));
export const isLast = (state: StepperState): boolean => state.step >= state.picked.length - 1;
export const goTo = (state: StepperState, step: number): StepperState => ({...state, step: Math.max(0, Math.min(state.picked.length - 1, step))});
/** «Дальше» needs the current question answered; «Назад» is always possible except on the first. */
export const canNext = (state: StepperState): boolean => !isLast(state) && isAnswered(state, state.step);
export const canBack = (state: StepperState): boolean => state.step > 0;
export const next = (state: StepperState): StepperState => canNext(state) ? goTo(state, state.step + 1) : state;
export const back = (state: StepperState): StepperState => goTo(state, state.step - 1);

/** A model marks its own pick in the label: «Вариант (Recommended)» / «(Рекомендуется)». The mark is shown subtly; the label sent stays whole. */
const RECOMMENDED = /\s*[(（]\s*(?:recommended|рекомендуется|рекомендую|рекомендован\w*)\s*[)）]\s*$/iu;
export function optionView(label: string): {title: string; recommended: boolean} {
  const title = label.replace(RECOMMENDED, '').trim();
  return {title: title || label, recommended: title !== label.trim() && !!title};
}

/** The answer of one question: its options, then the own text as «Other: …». */
export function answerFor(state: StepperState, q: number): string {
  const own = state.own[q]?.trim();
  return [...(state.picked[q] ?? []), ...(own ? [`Other: ${own}`] : [])].join(', ');
}
export function buildPayload(questions: QuestionItem[], state: StepperState): QuestionPayload {
  const answers: Record<string, string> = {};
  questions.forEach((question, q) => {answers[question.question] = answerFor(state, q);});
  const plain = (q: number) => [...(state.picked[q] ?? []), ...(state.own[q]?.trim() ? [state.own[q].trim()] : [])].join(', ');
  const text = questions.length === 1 ? plain(0) : questions.map((question, q) => `${question.header || question.question}: ${plain(q)}`).join('\n');
  return {text, answers, questions};
}
/** The questions the way the engine's tool took them (`multiSelect`), for `updatedInput`. */
export const toolQuestions = (questions: QuestionItem[]) =>
  questions.map(item => ({question: item.question, ...(item.header ? {header: item.header} : {}), multiSelect: item.multi, options: item.options.map(option => ({label: option.label, ...(option.description ? {description: option.description} : {})}))}));
