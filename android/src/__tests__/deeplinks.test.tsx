import React from 'react';
import {Text} from 'react-native';

jest.mock('../screens/WaitingScreen', () => ({WaitingScreen: () => null}));
jest.mock('../screens/chat/ChatScreens', () => ({ChatScreen: () => null, HubScreen: () => null, TaskChatScreen: () => null}));

import {chainFor} from '../deeplinks';
import {registerBuilder} from '../gora/restore';
import {peekProjectIntent, takeProjectIntent} from '../gora/project-intent';
import type {ProjectTask} from '../gora/projects';

registerBuilder('project', descriptor => <Text key={descriptor.projectId}>{descriptor.name}</Text>);
const task = {id: 't', projectId: 'p1', taskChatId: 'c', status: 'done', provider: 'claude-code', model: null, title: 'Задача'} as ProjectTask;

describe('deep links build a synthetic stack (architecture §5)', () => {
  it('an agent asks: the project\'s chat under Чаты, on the «Чат» segment', () => {
    const chain = chainFor({kind: 'question', projectId: 'p1', name: 'Сайт'});
    expect(chain.tab).toBe('chats');
    expect(chain.build()).toHaveLength(1);
    expect(takeProjectIntent('p1')).toEqual({segment: 'chat'});
  });
  it('several decisions: the page «Ждёт вас» on Главная', () => {
    expect(chainFor({kind: 'decisions'}).tab).toBe('home');
    expect(chainFor({kind: 'decisions'}).build()).toHaveLength(1);
  });
  it('an agent finished: the task conversation, its parent the project\'s «Задачи», both under Чаты', () => {
    const chain = chainFor({kind: 'finished', task, projectId: 'p1', name: 'Сайт'});
    expect(chain.tab).toBe('chats');
    const screens = chain.build();
    expect(screens).toHaveLength(2);
    expect(peekProjectIntent('p1')).toEqual({segment: 'tasks'});
    takeProjectIntent('p1');
  });
  it('a tool approval: the conversation at the card with the project as its parent, or alone under Чаты when there is no project', () => {
    expect(chainFor({kind: 'approval', chatId: 'c1', title: 'Шапка', projectId: 'p1', name: 'Сайт'}).build()).toHaveLength(2);
    takeProjectIntent('p1');
    expect(chainFor({kind: 'approval', chatId: 'c2', title: 'Беседа'}).build()).toHaveLength(1);
  });
  it('gora-mobile://hub: Gora\'s chat on top of Главная', () => {
    const chain = chainFor({kind: 'hub'});
    expect([chain.tab, chain.build().length]).toEqual(['home', 1]);
  });
});
