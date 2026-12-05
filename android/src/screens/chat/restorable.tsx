import React from 'react';
import {registerBuilder, registerScreen} from '../../gora/restore';
import {ChatScreen, HubScreen, TaskChatScreen} from './ChatScreens';
import {ProjectScreen} from '../ProjectScreen';
import type {ProjectTask} from '../../gora/projects';

/**
 * 2.0.0-beta.41: the chat screens that can be reopened from saved ids (see gora/restore.ts). Imported once by App.tsx.
 * A saved title is only a placeholder until the chat itself loads.
 */
registerScreen(HubScreen, props => props.root ? null : {kind: 'hub'});
registerBuilder('hub', () => <HubScreen/>);
registerScreen(ChatScreen, props => ({kind: 'chat', chatId: props.chatId, subChatId: props.subChatId ?? null, title: props.title}));
registerBuilder('chat', descriptor => <ChatScreen chatId={descriptor.chatId} subChatId={descriptor.subChatId} title={descriptor.title}/>);
registerScreen(ProjectScreen, props => ({kind: 'project', projectId: props.projectId, name: props.name}));
registerBuilder('project', descriptor => <ProjectScreen projectId={descriptor.projectId} name={descriptor.name}/>);
registerScreen(TaskChatScreen, props => ({kind: 'task', task: props.task as unknown as Record<string, unknown>, project: props.project, fromProject: props.fromProject}));
registerBuilder('task', descriptor => <TaskChatScreen task={descriptor.task as unknown as ProjectTask} project={descriptor.project} fromProject={descriptor.fromProject}/>);
