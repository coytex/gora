import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Animated, BackHandler, Keyboard, StyleSheet} from 'react-native';
import {dispatchBack} from './gora/back';
import {setProjectIntent} from './gora/project-intent';
import {amount, tween} from './motion';
import {Stack, hiddenFromReaders, useNav} from './nav';
import {TAB_LIST, resolveTab, rootBackTarget, visibleTabs, type OpenProjectOptions, type ProjectSegment, type TabId} from './tabs';
import {modulePredicate, useModules} from './gora/modules';
import {buildScreen, type NavSnapshot, type ScreenDescriptor} from './gora/restore';

/**
 * The tab shell without the screens: which tab is selected, which were visited (kept mounted), which one has a pushed screen
 * (its bar hides), the system Back (any other tab goes to Главная first, Главная leaves the app) and «Настройки» from the profile
 * button, pushed onto the stack of the tab the owner is on. App.tsx renders the real screens into it; the tests render stubs.
 */
/** A screen chain a tab's stack should take: consumed once by the `StackOpener` of `tab`. `raise` first looks for a screen to bring up. */
export type StackRequest = {tab: TabId; n: number; build: () => React.ReactNode[]; raise?: (descriptor: ScreenDescriptor | null) => boolean};

export function useTabsNav(restored?: NavSnapshot | null, projectName?: (projectId: string) => string | null) {
  // A restored last screen (see nav-state) opens its tab and keeps the tabs that had pushed screens mounted.
  // The bar without the tabs of modules the owner turned off (gora/modules.ts); the cached config is read before the first frame.
  const modules = useModules(), tabsKey = visibleTabs(modulePredicate(modules)).map(item => item.id).join();
  const tabs = useMemo(() => tabsKey.split(',') as TabId[], [tabsKey]);
  const tabsRef = useRef(tabs); tabsRef.current = tabs;
  const startTab = resolveTab((TAB_LIST.find(item => item.id === restored?.tab)?.id ?? 'home') as TabId, tabs);
  const [tab, setTab] = useState<TabId>(startTab), [visited, setVisited] = useState<Set<TabId>>(() => new Set<TabId>(['home', startTab, ...TAB_LIST.filter(item => restored?.stacks[item.id]?.length).map(item => item.id)]));
  // Detail screens (conversations, editors, pushed pages) get the full height: the tab bar hides.
  const [nested, setNested] = useState<Record<string, boolean>>({});
  const reporters = useMemo(() => Object.fromEntries(TAB_LIST.map(item => [item.id, (value: number | boolean) => setNested(previous => previous[item.id] === !!value ? previous : {...previous, [item.id]: !!value})])) as Record<TabId, (value: number | boolean) => void>, []);
  const tabRef = useRef<TabId>(tab);
  tabRef.current = tab;
  const go = useCallback((wanted: TabId) => {const next = resolveTab(wanted, tabsRef.current); Keyboard.dismiss(); setVisited(previous => previous.has(next) ? previous : new Set([...previous, next])); setTab(next);}, []);
  // Настройки open on top of the tab the owner is on, so Back returns there (not to Сервисы).
  const [profileOpen, setProfileOpen] = useState<{tab: TabId; n: number} | null>(null);
  const openProfile = useCallback(() => {setProfileOpen(previous => ({tab: tabRef.current, n: (previous?.n ?? 0) + 1}));}, []);
  // Screens asked for from anywhere (a project, a deep link): the tab's own stack takes them, see StackOpener.
  const [request, setRequest] = useState<StackRequest | null>(null);
  const ask = useCallback((target: TabId | 'current', build: () => React.ReactNode[], raise?: StackRequest['raise']) => {
    const next = target === 'current' ? tabRef.current : resolveTab(target, tabsRef.current);
    setRequest(previous => ({tab: next, n: (previous?.n ?? 0) + 1, build, raise}));
    if (next !== tabRef.current) go(next);
  }, [go]);
  const nameRef = useRef(projectName); nameRef.current = projectName;
  const openProject = useCallback((projectId: string, segment?: ProjectSegment, options?: OpenProjectOptions) => {
    setProjectIntent(projectId, {segment: segment ?? (options?.page ? 'project' : undefined), port: options?.port, page: options?.page, chatId: options?.chatId, subChatId: options?.subChatId});
    const name = options?.name ?? nameRef.current?.(projectId) ?? 'Проект';
    ask('current', () => [buildScreen({kind: 'project', projectId, name})], descriptor => descriptor?.kind === 'project' && descriptor.projectId === projectId);
  }, [ask]);
  const openChain = useCallback((target: TabId, build: () => React.ReactNode[]) => ask(target, build), [ask]);
  // A module turned off while its tab is open: the owner lands on Главная.
  useEffect(() => {if (!tabs.includes(tab)) go('home');}, [tabs, tab, go]);
  const backState = useRef({tab, nested, go, tabs});
  backState.current = {tab, nested, go, tabs};
  // Registered after the stacks' own handlers (children's effects run first), so it is asked first: with a pushed screen it
  // answers «not mine» (rootBackTarget → null) and the stack of the tab closes that screen.
  useEffect(() => {
    const handler = BackHandler.addEventListener('hardwareBackPress', () => {
      // keyboard, sheet, viewer, segment (gora/back.ts) before the page of the stack and the tab.
      if (dispatchBack(Keyboard.isVisible())) return true;
      const current = backState.current;
      const target = rootBackTarget(current.tab, !!current.nested[current.tab], current.tabs);
      if (!target) return false;
      current.go(target); return true;
    });
    return () => handler.remove();
  }, []);
  return {tab, tabs, go, visited, nested, reporters, profileOpen, openProfile, request, openProject, openChain};
}

/** Every visited tab, mounted once, each with its own stack; `settings` is what the profile button pushes. */
export function TabStacks({nav, roots, settings, restored, onScreens}: {nav: ReturnType<typeof useTabsNav>; roots: Record<TabId, React.ReactNode>; settings: React.ReactNode; restored?: NavSnapshot | null; onScreens?: (tab: TabId, screens: ScreenDescriptor[]) => void}) {
  return <>{TAB_LIST.map(item => nav.tabs.includes(item.id) && nav.visited.has(item.id) ? <TabPane key={item.id} active={nav.tab === item.id}>
    <Stack active={nav.tab === item.id} root={<>{roots[item.id]}<ProfileOpener request={nav.profileOpen} tab={item.id} settings={settings}/><StackOpener request={nav.request} tab={item.id}/></>} onDepthChange={nav.reporters[item.id]} initial={restored?.stacks[item.id]} onScreens={onScreens ? screens => onScreens(item.id, screens) : undefined}/>
  </TabPane> : null)}</>;
}

/**
 * Keeps every visited tab mounted; the newly selected one fades in and rises 6 dp (180 ms, `ease.out`). The very first mount (a cold
 * start, a restored tab) does not animate: it would double the entrance `FadeIn` of the app already plays.
 */
function TabPane({active, children}: {active: boolean; children: React.ReactNode}) {
  const progress = useRef(new Animated.Value(1)).current, first = useRef(true);
  useEffect(() => {
    if (first.current) {first.current = false; return;}
    if (!active) return;
    progress.setValue(0); tween(progress, 1, 'fade', {kind: 'opacity'}).start();
  }, [active, progress]);
  return <Animated.View {...hiddenFromReaders(!active)} style={[st.fill, !active && st.hidden, {opacity: progress.interpolate({inputRange: [0, 1], outputRange: [.4, 1]}), transform: [{translateY: progress.interpolate({inputRange: [0, 1], outputRange: [amount.riseSmall, 0]})}]}]}>{children}</Animated.View>;
}

/** «Настройки» from the profile button: pushed onto the stack of the tab that asked, so Back lands where the owner came from. */
export function ProfileOpener({request, tab, settings}: {request: {tab: TabId; n: number} | null; tab: TabId; settings: React.ReactNode}) {
  const {push} = useNav();
  // A tab first opened after the request was made starts «seen»: it must not push a stale Settings.
  const seen = useRef(request?.n ?? 0);
  useEffect(() => {if (request && request.tab === tab && request.n !== seen.current) {seen.current = request.n; push(settings);}}, [request, tab, push, settings]);
  return null;
}

/** Puts the screens of a request on the stack of its tab: a screen already there is raised, a deep link's parents appear at once. */
export function StackOpener({request, tab}: {request: StackRequest | null; tab: TabId}) {
  const nav = useNav();
  const seen = useRef(0);
  useEffect(() => {
    if (!request || request.tab !== tab || request.n === seen.current) return;
    seen.current = request.n;
    if (request.raise && nav.popTo(request.raise)) return;
    nav.pushMany(request.build());
  }, [request, tab, nav]);
  return null;
}

const st = StyleSheet.create({fill: {flex: 1}, hidden: {display: 'none'}});
