import type React from 'react';

/**
 * What the project screen shows that later parts of the plan fill in (the steps of the stream «project»): the panes of «Превью» and
 * «Изменения», the pages «Файлы проекта» (B21) and «Терминал» (B23). Until one is registered its segment or row is not on the screen
 * (an empty pane is never shipped); registering it makes it appear, with no change to the screen itself.
 */
export type PaneProps = {projectId: string; name: string; path: string; chatId: string; subChatId: string | null; active: boolean; /** goes to another segment of this project */ go: (segment: 'chat' | 'tasks' | 'preview' | 'changes' | 'project') => void; /** reads the folder's git again (the dot of «Изменения», the files line) after an action */ refreshWorkspace?: () => void; /** a tap on the shown segment: scroll to the top */ topSignal?: number; /** opens «Результаты» (B24) of the project */ openResults?: () => void; /** what a link asked of the project: a preview port, the version of a task */ intent?: {port?: number; versionChatId?: string}; /** the site scrolls down (the project folds its header and the segment row away) or up (they come back) */ onChrome?: (visible: boolean) => void};
export type ProjectPageProps = {projectId: string; name: string; path: string; chatId: string; /** hands a line to the project's chat: its pages close and «Чат» shows (the composer takes the line) */ ask?: (text: string, send?: boolean) => void};
type PaneId = 'preview' | 'changes';
type PageId = 'files' | 'terminal';
const panes = new Map<PaneId, React.ComponentType<PaneProps>>(), pages = new Map<PageId, React.ComponentType<ProjectPageProps>>();
export const registerProjectPane = (id: PaneId, component: React.ComponentType<PaneProps>) => {panes.set(id, component);};
export const registerProjectPage = (id: PageId, component: React.ComponentType<ProjectPageProps>) => {pages.set(id, component);};
export const projectPane = (id: PaneId) => panes.get(id) ?? null;
export const projectPage = (id: PageId) => pages.get(id) ?? null;
export const availablePanes = () => ({preview: panes.has('preview'), changes: panes.has('changes')});
export const resetProjectPanes = () => {panes.clear(); pages.clear();};
