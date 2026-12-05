import type {MessageDetail, TranscriptMessage} from '../contracts';
import {approvalSummary, approvalTitle, arrivedWhileAway, composerMode, conversationKind, findMatches, highlightParts, hitLabel, isApprovalStep, longTextHint, menuRows, parsePort, pendingCards, stepHit, switchesEngine, tooLong, visibleCard} from '../conversation';
import {stepsOf} from '../tool-steps';

const msg = (id: string, role: string, text: string, details: MessageDetail[] = []): TranscriptMessage => ({id, role, text, details});
const tool = (id: string, label: string, input: unknown, state = 'input-available', output?: unknown): MessageDetail =>
  ({id, kind: 'tool', label, state, text: [`Вход: ${JSON.stringify(input)}`, output === undefined ? '' : `Результат: ${JSON.stringify(output)}`].filter(Boolean).join('\n')});
const ask = (id: string, state = 'input-available', output?: unknown) => tool(id, 'AskUserQuestion', {questions: [{question: 'Продолжать?', options: [{label: 'Да'}, {label: 'Нет'}]}]}, state, output);

describe('the kind of a conversation', () => {
  it('names the six kinds from the role, the target and the place it is shown in', () => {
    expect(conversationKind({role: 'hub', target: 'hub'})).toBe('hub');
    expect(conversationKind({role: 'workspace', target: 'chat'})).toBe('free');
    expect(conversationKind({role: 'orchestrator', target: 'chat'})).toBe('project');
    expect(conversationKind({role: 'workspace', target: 'chat', bare: true})).toBe('project');
    expect(conversationKind({role: 'task', target: 'chat'})).toBe('task');
    expect(conversationKind({role: 'document', target: 'chat'})).toBe('document');
    expect(conversationKind({role: 'workspace', target: 'chat', helper: true})).toBe('helper');
  });
});

describe('the rows of the menu «…» (A15 table)', () => {
  const all = {voice: true, provider: true, mcp: true};
  it('Gora: search, ответвления, личность, голос, MCP, лимиты, экспорт — no rename and no archive', () => {
    expect(menuRows({kind: 'hub', ...all})).toEqual(['search', 'branches', 'persona', 'voice', 'mcp', 'limits', 'export']);
  });
  it('a free conversation also renames and archives', () => {
    expect(menuRows({kind: 'free', ...all})).toEqual(['search', 'branches', 'voice', 'mcp', 'limits', 'export', 'rename', 'archive']);
  });
  it('a project chat has no MCP row (B18 → B20 is the way to a project\'s servers)', () => {
    expect(menuRows({kind: 'project', ...all})).toEqual(['search', 'branches', 'voice', 'limits', 'export']);
  });
  it('a task: search, MCP, export — no ответвления, no voice, no limits (its own rows come from the screen)', () => {
    expect(menuRows({kind: 'task', ...all})).toEqual(['search', 'mcp', 'export']);
  });
  it('a document: search, limits, export', () => {
    expect(menuRows({kind: 'document', ...all})).toEqual(['search', 'limits', 'export']);
  });
  it('the viewer only reads: search, MCP, limits, export', () => {
    expect(menuRows({kind: 'free', viewer: true, ...all})).toEqual(['search', 'mcp', 'limits', 'export']);
  });
  it('an archived conversation keeps only «Найти в чате» and «Экспорт»', () => {
    expect(menuRows({kind: 'free', archived: true, ...all})).toEqual(['search', 'export']);
  });
  it('the voice row waits for voice to be available, MCP for a page to open, a helper has no menu', () => {
    expect(menuRows({kind: 'hub', voice: false, provider: true, mcp: false})).toEqual(['search', 'branches', 'persona', 'limits', 'export']);
    expect(menuRows({kind: 'helper', ...all})).toEqual([]);
  });
});

describe('search in the chat (A17)', () => {
  const list = [msg('1', 'user', 'Привет, как дела?'), msg('2', 'assistant', 'Дела хорошо. Привет!', [tool('t', 'Read', {file_path: 'a.ts'})]), msg('3', 'user', 'Прочитай файл @[file:1|/srv/x/Отчёт.pdf]')];
  it('finds case-insensitively in the text of both sides and in the names of steps; one character finds nothing', () => {
    expect(findMatches(list, 'ПРИВЕТ').hits.map(hit => hit.messageId)).toEqual(['1', '2']);
    expect(findMatches(list, 'read').hits.map(hit => hit.messageId)).toEqual(['2']);
    expect(findMatches(list, 'п').hits).toEqual([]);
    expect(findMatches(list, 'Привет').capped).toBe(false);
  });
  it('does not search inside the mention tokens of attached files', () => {
    expect(findMatches(list, 'srv/x').hits).toEqual([]);
    expect(findMatches(list, 'Прочитай').hits.map(hit => hit.messageId)).toEqual(['3']);
  });
  it('the arrows wrap around and «2 из 7» counts from one', () => {
    expect(stepHit(-1, 3, 1)).toBe(0); expect(stepHit(-1, 3, -1)).toBe(2);
    expect(stepHit(2, 3, 1)).toBe(0); expect(stepHit(0, 3, -1)).toBe(2);
    expect(stepHit(0, 0, 1)).toBe(-1);
    expect(hitLabel(1, 7)).toBe('2 из 7'); expect(hitLabel(-1, 0)).toBe('Нет совпадений');
  });
  it('splits a text at the matches for the highlight', () => {
    expect(highlightParts('Привет, привет', 'прив')).toEqual([{text: 'Прив', hit: true}, {text: 'ет, ', hit: false}, {text: 'прив', hit: true}, {text: 'ет', hit: false}]);
    expect(highlightParts('abc', 'x')).toEqual([{text: 'abc', hit: false}]);
  });
});

describe('what waits above the composer (A28)', () => {
  it('an unanswered question of the newest answer is one card', () => {
    const cards = pendingCards([msg('1', 'user', 'q'), msg('2', 'assistant', 'Нужен ответ', [ask('a')])]);
    expect(cards.map(card => card.kind)).toEqual(['question']);
  });
  it('a reply sent after the question settles it: nothing waits', () => {
    expect(pendingCards([msg('2', 'assistant', 'x', [ask('a')]), msg('3', 'user', 'Да')])).toEqual([]);
  });
  it('a question the engine timed out becomes one grey «expired» line', () => {
    const cards = pendingCards([msg('2', 'assistant', 'x', [ask('a', 'output-available', 'Timed out')])]);
    expect(cards).toEqual([expect.objectContaining({kind: 'expired', what: 'question'})]);
  });
  it('a question the engine could not ask on a screen (error result) still waits for the phone\'s answer', () => {
    const cards = pendingCards([msg('2', 'assistant', 'x', [{...ask('a', 'output-error'), text: 'Вход: {"questions":[{"question":"Продолжать?","options":[{"label":"Да"}]}]}\nОшибка: "Нет интерфейса для вопросов"'}])]);
    expect(cards.map(card => card.kind)).toEqual(['question']);
  });
  it('an answered question is not a card', () => {
    expect(pendingCards([msg('2', 'assistant', 'x', [ask('a', 'output-available', 'Да')])])).toEqual([]);
  });
  it('only the newest plan stands; several waiting things keep the order the agent asked them', () => {
    const plan = (id: string, text: string) => tool(id, 'ExitPlanMode', {plan: text}, 'input-available');
    const cards = pendingCards([msg('2', 'assistant', 'x', [plan('p1', '# Старый'), ask('a'), plan('p2', '# Новый')])]);
    expect(cards.map(card => `${card.kind}:${'step' in card ? card.step.id : ''}`)).toEqual(['question:a', 'plan:p2']);
  });
  it('a tool waiting for approval is a card with the tool in words and the command in one line', () => {
    const cards = pendingCards([msg('2', 'assistant', 'x', [tool('b1', 'Bash', {command: 'rm -rf  build\n&& npm ci'}, 'approval-requested')])]);
    expect(cards).toHaveLength(1);
    const card = cards[0];
    expect(card.kind).toBe('approval');
    if (card.kind === 'approval') expect(card.approval).toEqual({id: 'b1', tool: 'Bash', title: 'Запустить команду', summary: 'rm -rf build && npm ci'});
  });
  it('a live answer shows its approval while the agent works (the strip does not wait for the end)', () => {
    const details = [tool('b1', 'Edit', {file_path: 'src/a.ts', old_string: 'a', new_string: 'b'}, 'approval-requested')];
    const cards = pendingCards([msg('1', 'user', 'q')], {details, running: true});
    expect(cards.map(card => card.kind)).toEqual(['approval']);
    expect(cards[0].messageId).toBe('live');
  });
  it('approvalTitle / approvalSummary / isApprovalStep read the step', () => {
    const [bash] = stepsOf([tool('b', 'Bash', {command: 'ls'}, 'approval-requested')], true);
    expect(isApprovalStep(bash)).toBe(true); expect(approvalTitle(bash)).toBe('Запустить команду'); expect(approvalSummary(bash)).toBe('ls');
    const [done] = stepsOf([tool('b', 'Bash', {command: 'ls'}, 'output-available', 'ok')], false);
    expect(isApprovalStep(done)).toBe(false);
  });
  it('«ещё N» rotates through the queue', () => {
    const cards = pendingCards([msg('2', 'assistant', 'x', [ask('a'), tool('b1', 'Bash', {command: 'ls'}, 'approval-requested'), tool('b2', 'Bash', {command: 'pwd'}, 'approval-requested')])]);
    expect(cards).toHaveLength(3);
    expect(visibleCard(cards, 0)).toMatchObject({more: 2, index: 0});
    expect(visibleCard(cards, 4).index).toBe(1);
    expect(visibleCard([], 0)).toEqual({card: null, more: 0, index: 0});
  });
});

describe('«Новые» on the scroll-down button', () => {
  const list = ['a', 'b', 'c', 'd'].map(id => msg(id, 'assistant', id));
  it('counts what arrived after the last message seen while the owner reads far above', () => {
    expect(arrivedWhileAway('b', list, true)).toBe(2);
    expect(arrivedWhileAway('d', list, true)).toBe(0);
    expect(arrivedWhileAway('b', list, false)).toBe(0);
    expect(arrivedWhileAway(undefined, list, true)).toBe(0);
  });
});

describe('the composer states (A29)', () => {
  it('is replaced by a line for the viewer and for the archive, hidden for a helper', () => {
    expect(composerMode({viewer: false, archived: false, helper: false})).toBe('full');
    expect(composerMode({viewer: true, archived: false, helper: false})).toBe('locked');
    expect(composerMode({viewer: true, archived: true, helper: false})).toBe('archived');
    expect(composerMode({viewer: false, archived: false, helper: true})).toBe('hidden');
  });
  it('the long-text hint starts at 6000 characters and the hard stop is 20000', () => {
    expect(longTextHint(5999)).toBeNull();
    expect(longTextHint(7214)).toBe('Длинный текст · 7 214 знаков · Прикрепить как файл');
    expect(tooLong(20000)).toBe(false); expect(tooLong(20001)).toBe(true);
  });
  it('another engine in a started chat asks first (A27); an empty chat switches at once', () => {
    expect(switchesEngine('claude-code', 'codex', true)).toBe(true);
    expect(switchesEngine('claude-code', 'codex', false)).toBe(false);
    expect(switchesEngine('claude-code', 'claude-code', true)).toBe(false);
    expect(switchesEngine(null, 'codex', true)).toBe(false);
  });
});

describe('a link to a port of the project', () => {
  it('knows localhost and 127.0.0.1 ports and nothing else', () => {
    expect(parsePort('http://localhost:3000/app')).toBe(3000);
    expect(parsePort('127.0.0.1:5173')).toBe(5173);
    expect(parsePort('https://example.com:3000')).toBeNull();
    expect(parsePort('http://localhost')).toBeNull();
    expect(parsePort('http://localhost:99999')).toBeNull();
  });
});
