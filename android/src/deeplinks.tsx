import React from 'react';
import {buildScreen} from './gora/restore';
import {setProjectIntent} from './gora/project-intent';
import type {ProjectTask} from './gora/projects';
import type {TabId} from './tabs';
import {WaitingScreen} from './screens/WaitingScreen';
import {ChatScreen, HubScreen, TaskChatScreen} from './screens/chat/ChatScreens';

/**
 * A notification (or a widget) always builds a synthetic stack (architecture §5): the tab's root, then the parent, then the target, so Back
 * leads to the parent that makes sense and not out of the app. This is the table for area A; `useTabs().openChain(tab, build)` plays it.
 *  - an agent asks → the project's chat in Чаты (several decisions: A02 on Главная)
 *  - an agent finished → the task's conversation, its parent the project's «Задачи»
 *  - a result is ready (B24) → the project, «Проект» under it, and «Результаты» pushed over it
 *  - a tool approval → the conversation at the approval card, its parent the project (or Чаты)
 *  - `gora-mobile://hub` → Gora's chat on Главная
 * A sheet is never a target.
 */
export type DeepLink =
  | {kind: 'question'; projectId: string; name: string}
  | {kind: 'decisions'}
  | {kind: 'results'; projectId: string; name: string}
  | {kind: 'finished'; task: ProjectTask; projectId: string; name: string}
  | {kind: 'approval'; chatId: string; subChatId?: string | null; title: string; projectId?: string | null; name?: string}
  | {kind: 'hub'};

export type Chain = {tab: TabId; build: () => React.ReactNode[]};

export function chainFor(link: DeepLink): Chain {
  switch (link.kind) {
    case 'question': return {tab: 'chats', build: () => {setProjectIntent(link.projectId, {segment: 'chat'}); return [buildScreen({kind: 'project', projectId: link.projectId, name: link.name})];}};
    case 'results': return {tab: 'chats', build: () => {setProjectIntent(link.projectId, {segment: 'project', page: 'results'}); return [buildScreen({kind: 'project', projectId: link.projectId, name: link.name})];}};
    case 'decisions': return {tab: 'home', build: () => [<WaitingScreen key="waiting"/>]};
    case 'finished': return {tab: 'chats', build: () => {
      setProjectIntent(link.projectId, {segment: 'tasks'});
      return [buildScreen({kind: 'project', projectId: link.projectId, name: link.name}), <TaskChatScreen key="task" task={link.task} project={link.name} fromProject/>];
    }};
    case 'approval': return {tab: 'chats', build: () => {
      const chat = <ChatScreen key="chat" chatId={link.chatId} subChatId={link.subChatId} title={link.title}/>;
      if (!link.projectId) return [chat];
      setProjectIntent(link.projectId, {segment: 'chat'});
      return [buildScreen({kind: 'project', projectId: link.projectId, name: link.name ?? 'Проект'}), chat];
    }};
    case 'hub': return {tab: 'home', build: () => [<HubScreen key="hub"/>]};
  }
}
