import type React from 'react';
import {createContext, useContext} from 'react';
import type {IconName} from './icons';
import {metrics} from './motion-tokens';
import type {ModuleId} from './gora/modules';

export type TabId = 'home' | 'chats' | 'spaces' | 'more';
/**
 * The bottom bar, in order: four tabs. «Проекты» and «Беседы» are one place now (Чаты); «Досье» moved to Сервисы.
 * Icon-only, the label is shown under the active tab; `label` is also the accessibility label.
 */
export const TAB_LIST: {id: TabId; label: string; icon: IconName}[] = [
  {id: 'home', label: 'Главная', icon: 'home'},
  {id: 'chats', label: 'Чаты', icon: 'chat'},
  {id: 'spaces', label: 'Пространства', icon: 'notebook-pen'},
  {id: 'more', label: 'Сервисы', icon: 'apps'},
];
/** The module a tab belongs to: while it is off the tab leaves the bar (a tab without an entry is core). */
export const TAB_MODULE: Partial<Record<TabId, ModuleId>> = {spaces: 'spaces'};
/** The bar the owner sees: `TAB_LIST` without the tabs of modules that are off (`isOn` answers for a module; all on by default). */
export function visibleTabs(isOn: (id: ModuleId) => boolean = () => true): {id: TabId; label: string; icon: IconName}[] {
  return TAB_LIST.filter(item => {const module = TAB_MODULE[item.id]; return !module || isOn(module);});
}
/** The tab to show: itself while it is in the bar, otherwise Главная (a module was turned off under the owner, a restored tab is gone). */
export const resolveTab = (tab: TabId, available: readonly TabId[]): TabId => available.includes(tab) ? tab : 'home';
/** The segments of a project screen (area B owns them; `chat` is the default). */
export type ProjectSegment = 'chat' | 'tasks' | 'preview' | 'changes' | 'project';
export type OpenProjectOptions = {/** shown until the project screen has its own title */ name?: string; /** a `localhost:N` link of the chat: open «Превью» on this port */ port?: number; /** a page over the project: its results (B24), a plan (B19, with chatId and subChatId) or its settings (B27) */ page?: 'results' | 'plan' | 'settings'; chatId?: string; subChatId?: string};
export type TabsValue = {
  tab: TabId; go: (tab: TabId) => void; openProfile: () => void;
  /**
   * Opens a project from anywhere: the project screen is pushed onto the stack of the tab the owner is on (the tab does not change,
   * Back returns where they came from). A project that is already in that stack is raised, never duplicated.
   */
  openProject: (projectId: string, segment?: ProjectSegment, options?: OpenProjectOptions) => void;
  /** A synthetic stack for a deep link: selects `tab`, then puts these screens on its stack (all but the last at once, the last slides in). */
  openChain: (tab: TabId, build: () => React.ReactNode[]) => void;
  /** the width of the floating «Агенты в работе» pill (0: none), so the bar's top line opens under it */
  setDock: (width: number) => void; dockInset: number;
};
export const TabsContext = createContext<TabsValue>({tab: 'home', go: () => {}, openProfile: () => {}, openProject: () => {}, openChain: () => {}, setDock: () => {}, dockInset: 0});
export function useTabs() {return useContext(TabsContext);}
/**
 * How much room the floating «Агенты в работе» pill takes at the bottom of a scrolling tab: `DOCK_INSET` (52 dp) while the pill
 * shows, 0 without it. A tab adds it to its bottom padding instead of guessing a number of its own (Home used 160, Чаты 128).
 */
export const DOCK_INSET = metrics.dockInset;
export const dockInsetFor = (dockWidth: number) => dockWidth > 0 ? DOCK_INSET : 0;
export function useDockInset(): number {return useContext(TabsContext).dockInset;}
/**
 * The system Back on a screen that is not pushed: from any other tab it goes to Главная first (the tab to select), on Главная
 * (or with a pushed screen, which the stack closes itself) it is not ours (null: the next handler, finally leaving the app).
 */
export function rootBackTarget(tab: TabId, pushed: boolean, available?: readonly TabId[]): TabId | null {
  if (available && tab !== 'home' && !available.includes(tab)) return 'home';
  return tab === 'home' || pushed ? null : 'home';
}
