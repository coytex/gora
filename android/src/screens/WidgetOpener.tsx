import React, {useEffect, useRef} from 'react';
import {AppState} from 'react-native';
import {invalidate} from '../api';
import {call, errorText} from '../native';
import {useNav} from '../nav';
import {useTabs} from '../tabs';
import {useToast} from '../ui';
import {createQuickNote} from '../gora/life';
import type {ProjectOverview} from '../gora/projects';
import {widgets, type WidgetOpen} from '../gora/widgets';
import {moduleOn, type ModuleId} from '../gora/modules';
import {TaskChatScreen} from './chat/ChatScreens';
import {NoteEditor} from './files/NoteEditor';
import {BoardsScreen} from './life/BoardsScreens';
import {CalendarScreen} from './life/CalendarScreen';
import {RemindersScreen} from './life/RemindersScreen';

const TARGET_MODULE: Partial<Record<WidgetOpen['target'], ModuleId>> = {board: 'boards', calendar: 'calendar', note: 'files'};
/** Whether the module behind a widget target is on (reminders, tasks and projects are core). */
export const widgetTargetOn = (target: WidgetOpen['target']) => {const module = TARGET_MODULE[target]; return !module || moduleOn(module);};

/**
 * Lives in the Главная stack (App.tsx): a home-screen widget tap (WidgetLaunchActivity → `widgetsTakeOpen` / `widgetOpen`) opens
 * the agent's task chat, the boards, reminders, calendar or a new note on top of Главная. Read on mount, on the event and on resume.
 */
export function WidgetOpener() {
  const {push} = useNav(), tabs = useTabs(), toast = useToast();
  const ref = useRef({push, tabs, toast});
  ref.current = {push, tabs, toast};
  useEffect(() => {
    let busy = false, last = {key: '', at: 0};
    const open = async (request: WidgetOpen | null) => {
      if (!request || busy) return;
      // The event and the resume read can both deliver the same tap: open it once.
      const key = JSON.stringify(request);
      if (key === last.key && Date.now() - last.at < 3000) return;
      last = {key, at: Date.now()};
      const {push: show, tabs: nav, toast: notify} = ref.current;
      // A widget of a module the owner turned off since: open Главная instead.
      if (!widgetTargetOn(request.target)) {nav.go('home'); return;}
      busy = true;
      try {
        switch (request.target) {
          case 'projects': nav.go('chats'); break;
          case 'task': {
            nav.go('home');
            const overview = await call<ProjectOverview[]>('projectOrchestrator.overview');
            for (const project of overview || []) {
              const task = project.tasks.find(item => item.id === request.task || (!!request.chat && item.taskChatId === request.chat));
              if (task) {show(<TaskChatScreen task={task} project={project.name}/>); return;}
            }
            notify.show('Задача уже не найдена', 'error');
            break;
          }
          case 'board': nav.go('home'); show(<BoardsScreen/>); break;
          case 'reminders': nav.go('home'); show(<RemindersScreen/>); break;
          case 'calendar': nav.go('home'); show(<CalendarScreen/>); break;
          case 'note': {
            nav.go('home');
            const note = await createQuickNote(); invalidate('files');
            show(<NoteEditor path={note.path} created/>);
            break;
          }
          default: nav.go('home');
        }
      } catch (failure) {ref.current.toast.show(errorText(failure), 'error');}
      finally {busy = false;}
    };
    void widgets.takeOpen().then(open);
    const off = widgets.onOpen(request => void open(request));
    const resume = AppState.addEventListener('change', state => {if (state === 'active') void widgets.takeOpen().then(open);});
    return () => {off(); resume.remove();};
  }, []);
  return null;
}
