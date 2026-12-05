/**
 * The Back flows of the tab shell (goal 2a): Главная → Настройки → Back returns to Главная, a root tab goes to Главная first,
 * Главная leaves the app, and the profile button opens Настройки on whichever tab is active. The real shell (useTabsNav + TabStacks)
 * runs with stub screens and a BackHandler that asks the latest handler first, like React Native does.
 */
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {BackHandler, Keyboard, Text} from 'react-native';
import {registerBack, resetBack} from '../src/gora/back';
import {registerBuilder, registerScreen} from '../src/gora/restore';
import {takeProjectIntent} from '../src/gora/project-intent';
import {TabStacks, useTabsNav} from '../src/tab-shell';
import {useNav} from '../src/nav';
import type {TabId} from '../src/tabs';
import {forgetModules, refreshModules} from '../src/gora/modules';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const settle = () => new Promise<void>(resolve => setTimeout(resolve, 700));
const handlers: (() => boolean)[] = [];
const pressBack = () => {for (let index = handlers.length - 1; index >= 0; index--) if (handlers[index]()) return true; return false;};
let shell!: ReturnType<typeof useTabsNav>;
const navs: Partial<Record<TabId, ReturnType<typeof useNav>>> = {};
const stub = (id: TabId) => function Stub() {navs[id] = useNav(); return <Text>{id}</Text>;};
const roots = Object.fromEntries((['home', 'chats', 'spaces', 'more'] as TabId[]).map(id => {const Stub = stub(id); return [id, <Stub key={id}/>];})) as Record<TabId, React.ReactNode>;
const settings = <Text>настройки</Text>;
function ProjectStub({projectId}: {projectId: string}) {return <Text>проект {projectId}</Text>;}
registerScreen(ProjectStub, props => ({kind: 'project', projectId: props.projectId, name: 'Проект'}));
registerBuilder('project', descriptor => <ProjectStub projectId={descriptor.projectId}/>);
function Harness() {shell = useTabsNav(undefined, id => id === 'p1' ? 'Сайт' : null); return <TabStacks nav={shell} roots={roots} settings={settings}/>;}
const depth = (id: TabId) => navs[id]?.depth ?? 0;

async function mount() {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {tree = renderer.create(<Harness/>);});
  return tree;
}
const run = async (action: () => void) => {await act(async () => {action(); await settle();});};

beforeEach(() => {
  resetBack();
  handlers.length = 0;
  for (const id of Object.keys(navs)) delete navs[id as TabId];
  jest.spyOn(BackHandler, 'addEventListener').mockImplementation(((_event: string, handler: () => boolean) => {
    handlers.push(handler);
    return {remove: () => {const index = handlers.indexOf(handler); if (index >= 0) handlers.splice(index, 1);}};
  }) as never);
});
afterEach(() => {jest.restoreAllMocks(); forgetModules();});

describe('tab shell Back', () => {
  it('the shell asks first: its handler is registered after the stacks own (children register first)', async () => {
    const tree = await mount();
    expect(handlers.length).toBe(2); // the home stack and the shell
    act(() => tree.unmount());
    expect(handlers.length).toBe(0);
  });
  it('profile button on Главная pushes Настройки on the home stack and Back pops it', async () => {
    const tree = await mount();
    await run(() => shell.openProfile());
    expect(depth('home')).toBe(1);
    expect(shell.nested.home).toBe(true);
    let handled = false;
    await run(() => {handled = pressBack();});
    expect(handled).toBe(true);
    expect(depth('home')).toBe(0);
    expect(shell.tab).toBe('home');
    act(() => tree.unmount());
  });
  it('on Главная with nothing pushed Back is not handled (the app may leave)', async () => {
    const tree = await mount();
    expect(pressBack()).toBe(false);
    act(() => tree.unmount());
  });
  it('profile button on Чаты pushes onto the chats stack, not home; Back pops, then goes to Главная', async () => {
    const tree = await mount();
    await run(() => shell.go('chats'));
    await run(() => shell.openProfile());
    expect(depth('chats')).toBe(1);
    expect(depth('home')).toBe(0);
    await run(() => {pressBack();});
    expect(depth('chats')).toBe(0);
    expect(shell.tab).toBe('chats');
    await run(() => {pressBack();});
    expect(shell.tab).toBe('home');
    expect(pressBack()).toBe(false);
    act(() => tree.unmount());
  });
  it('a pushed screen on a root tab is closed before the tab goes to Главная', async () => {
    const tree = await mount();
    await run(() => shell.go('more'));
    await run(() => navs.more!.push(<Text>экран</Text>));
    expect(depth('more')).toBe(1);
    await run(() => {pressBack();});
    expect(depth('more')).toBe(0);
    expect(shell.tab).toBe('more');
    act(() => tree.unmount());
  });
  it('a tab first opened after the request was made does not push a stale Настройки', async () => {
    const tree = await mount();
    await run(() => shell.openProfile());
    expect(depth('home')).toBe(1);
    await run(() => shell.go('spaces'));
    expect(depth('spaces')).toBe(0);
    await run(() => shell.go('home'));
    expect(depth('home')).toBe(1);
    act(() => tree.unmount());
  });
  it('a second request on the same tab pushes again', async () => {
    const tree = await mount();
    await run(() => shell.openProfile());
    await run(() => {pressBack();});
    expect(depth('home')).toBe(0);
    await run(() => shell.openProfile());
    expect(depth('home')).toBe(1);
    act(() => tree.unmount());
  });
});

describe('openProject and deep links (A30, architecture §5)', () => {
  it('openProject from anywhere pushes the project onto the stack of the tab the owner is on; the tab does not change', async () => {
    const tree = await mount();
    await run(() => shell.go('more'));
    await run(() => shell.openProject('p1', 'tasks'));
    expect(shell.tab).toBe('more');
    expect(depth('more')).toBe(1);
    expect(depth('chats')).toBe(0);
    expect(takeProjectIntent('p1')).toEqual({segment: 'tasks', port: undefined});
    await run(() => {pressBack();});
    expect(depth('more')).toBe(0);
    expect(shell.tab).toBe('more');
    act(() => tree.unmount());
  });
  it('a project already in the stack is raised, never duplicated', async () => {
    const tree = await mount();
    await run(() => shell.openProject('p1'));
    await run(() => navs.home!.push(<Text>задача</Text>));
    expect(depth('home')).toBe(2);
    await run(() => shell.openProject('p1'));
    expect(depth('home')).toBe(1);
    await run(() => shell.openProject('p1'));
    expect(depth('home')).toBe(1);
    await run(() => shell.openProject('p2'));
    expect(depth('home')).toBe(2);
    act(() => tree.unmount());
  });
  it('a deep link builds a synthetic stack: the parent is already in place, Back goes to the parent and then to the tab root', async () => {
    const tree = await mount();
    await run(() => shell.openChain('chats', () => [<Text key="a">родитель</Text>, <Text key="b">цель</Text>]));
    expect(shell.tab).toBe('chats');
    expect(depth('chats')).toBe(2);
    await run(() => {pressBack();});
    expect(depth('chats')).toBe(1);
    await run(() => {pressBack();});
    expect(depth('chats')).toBe(0);
    expect(shell.tab).toBe('chats');
    await run(() => {pressBack();});
    expect(shell.tab).toBe('home');
    act(() => tree.unmount());
  });
});

describe('Back goes keyboard, sheet, page, tab, Главная, out', () => {
  it('an open sheet is closed before the page under it, the page before the tab, the tab before Главная; then the app may leave', async () => {
    const tree = await mount();
    await run(() => shell.go('chats'));
    await run(() => navs.chats!.push(<Text>страница</Text>));
    const closed = jest.fn();
    const off = registerBack('sheet', () => {closed(); off(); return true;});
    await run(() => {pressBack();});
    expect(closed).toHaveBeenCalledTimes(1);
    expect(depth('chats')).toBe(1);
    await run(() => {pressBack();});
    expect(depth('chats')).toBe(0);
    expect(shell.tab).toBe('chats');
    await run(() => {pressBack();});
    expect(shell.tab).toBe('home');
    expect(pressBack()).toBe(false);
    act(() => tree.unmount());
  });
  it('a visible keyboard takes the press first: it is dismissed and nothing else moves', async () => {
    const tree = await mount();
    await run(() => navs.home!.push(<Text>страница</Text>));
    jest.spyOn(Keyboard, 'isVisible').mockReturnValue(true);
    const dismiss = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {});
    await run(() => {expect(pressBack()).toBe(true);});
    expect(dismiss).toHaveBeenCalled();
    expect(depth('home')).toBe(1);
    act(() => tree.unmount());
  });
});

describe('a module turned off under the shell', () => {
  it('the tab of an off module is not in the bar and not mounted; a request for it lands on Главная', async () => {
    await refreshModules(async () => ({modules: {spaces: 'off'}}));
    await mount();
    expect(shell.tabs).toEqual(['home', 'chats', 'more']);
    await run(() => shell.go('spaces'));
    expect(shell.tab).toBe('home');
    expect(navs.spaces).toBeUndefined();
  });
  it('turning spaces off while its tab is open moves to Главная; Back from a hidden tab is Главная', async () => {
    await mount();
    await run(() => shell.go('spaces'));
    expect(shell.tab).toBe('spaces');
    await act(async () => {await refreshModules(async () => ({modules: {spaces: 'off'}})); await settle();});
    expect(shell.tab).toBe('home');
    await run(() => shell.go('chats'));
    let handled = false;
    await run(() => {handled = pressBack();});
    expect(handled).toBe(true);
    expect(shell.tab).toBe('home');
  });
  it('a restored last screen on a hidden tab opens Главная', async () => {
    await refreshModules(async () => ({modules: {spaces: 'off'}}));
    function Restored() {shell = useTabsNav({v: 1, at: 1, tab: 'spaces', stacks: {}, live: []} as never); return <TabStacks nav={shell} roots={roots} settings={settings}/>;}
    await act(async () => {renderer.create(<Restored/>);});
    expect(shell.tab).toBe('home');
  });
});

