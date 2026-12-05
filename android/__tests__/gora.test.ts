import {modelLabel, modelName, providerName} from '../src/screens/chat/models';
import {stepsOf, toolTitle, reasoningOf} from '../src/gora/chat';
import {parsePath, rpcPath, errorText} from '../src/native';
import {toHelperCard, type ProjectTask} from '../src/gora/projects';

describe('model labels', () => {
  it('turns ids into names', () => {
    expect(modelName('claude-sonnet-4-5-20250929')).toBe('Sonnet 4.5');
    expect(modelName('claude-3-5-haiku-latest')).toBe('Haiku 3.5');
    expect(modelName('opus')).toBe('Opus');
    expect(modelName('')).toBe('по умолчанию');
    expect(providerName('claude-code')).toBe('Claude');
    expect(providerName('openai:litellm')).toBe('litellm');
    expect(modelLabel('codex', 'gpt-5-codex')).toBe('GPT-5 Codex');
  });
});

describe('rpc paths', () => {
  it('round-trips procedure and input', () => {
    const path = rpcPath('chats.list', {projectId: 'p1'});
    expect(parsePath(path)).toEqual({procedure: 'chats.list', input: {projectId: 'p1'}});
    expect(parsePath('projectOrchestrator.overview')).toEqual({procedure: 'projectOrchestrator.overview', input: {}});
  });
  it('explains codes in Russian', () => {
    expect(errorText('LOCKED')).toMatch(/заблокирована/);
    expect(errorText('SOMETHING_NEW')).toContain('SOMETHING_NEW');
  });
  it('reads a typed ENGINE_UNAVAILABLE error from sendToTask (string, coded error, message only) without crashing', () => {
    expect(errorText('ENGINE_UNAVAILABLE')).toMatch(/недоступен/);
    expect(errorText(Object.assign(new Error('x'), {code: 'ENGINE_UNAVAILABLE'}))).toMatch(/недоступен/);
    expect(errorText({code: 'ENGINE_UNAVAILABLE'})).toMatch(/недоступен/);
    expect(errorText(new Error('ENGINE_UNAVAILABLE'))).toEqual(expect.any(String));
    expect(errorText(null)).toEqual(expect.any(String));
  });
});

describe('answer trail', () => {
  const details = [
    {id: 'r', kind: 'reasoning' as const, label: 'Рассуждение', text: 'Сначала посмотрю файлы', state: 'complete'},
    {id: 't1', kind: 'tool' as const, label: 'Bash', text: 'Вход: {"command":"npm test"}', state: 'output-available'},
    {id: 't2', kind: 'tool' as const, label: 'mcp__gora__show_image', text: 'Вход: {"paths":["/srv/a.png"]}', state: 'input-available'},
    {id: 't3', kind: 'tool' as const, label: 'Edit', text: 'Ошибка: no match', state: 'output-error'},
  ];
  it('maps tools to friendly steps', () => {
    const live = stepsOf(details, true);
    expect(live.map(step => step.label)).toEqual(['Команда', 'Изображение', 'Правка файла']);
    expect(live.map(step => step.ok)).toEqual([true, undefined, false]);
    expect(live[0].brief).toBe('npm test');
    // 2.0.0-beta.40: a tool that never finished in a finished answer is interrupted (red), not a green check
    expect(stepsOf(details, false)[1]).toMatchObject({ok: false, status: "interrupted"});
    expect(stepsOf(details, false)[0]).toMatchObject({ok: true, status: "done"});
    expect(toolTitle('some_custom_tool')).toBe('Some custom tool');
    expect(reasoningOf(details)).toBe('Сначала посмотрю файлы');
  });
});

describe('task cards', () => {
  it('maps Gora statuses onto CRM helper tones', () => {
    const task = {id: 't', projectId: 'p', taskChatId: 'c', status: 'needs_input', provider: 'codex', model: null, title: 'Почини сборку'} as ProjectTask;
    const card = toHelperCard(task, 1);
    expect(card.status).toBe('waiting');
    expect(card.current).toMatch(/Ждёт/);
  });
});

import {splitMentions} from '../src/screens/chat/Conversation';
describe('screen context', () => {
  it('collapses the overlay screen text into a chip', () => {
    const value = splitMentions('Что сейчас на экране телефона (текст экрана):\nSettings\nApps\n\nВопрос: Что открыто?');
    expect(value).toEqual({text: 'Что открыто?', mentions: ['Экран телефона'], paths: [null], secrets: []});
  });
});
