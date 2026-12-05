import React, {createContext, useCallback, useContext, useEffect, useMemo, useRef, useState} from 'react';
import {Animated, BackHandler, Dimensions, Keyboard, StyleSheet, View} from 'react-native';
import {palette} from './theme';
import {SwipeControl, tween, useSwipeBack} from './motion';
import {buildScreen, describeElement, type ScreenDescriptor} from './gora/restore';
import {dispatchBack} from './gora/back';
import {ErrorBoundary} from './components/ErrorBoundary';
import {ActiveContext, useScreenActive} from './screen-active';

type Route = {key: number; element: React.ReactNode; offset: Animated.Value};
type Nav = {
  push: (element: React.ReactNode) => void; pop: () => void; popToRoot: () => void; depth: number;
  /**
   * A synthetic stack for a deep link (a notification): every screen but the last appears at once, already in place, and the last one
   * slides in, so Back leads to the parent that makes sense and not out of the app (architecture §5 item 5).
   */
  pushMany: (elements: React.ReactNode[]) => void;
  /** The screens of this stack as their saved descriptors (null for a screen that cannot be reopened), bottom first. */
  screens: () => (ScreenDescriptor | null)[];
  /** Closes everything above the topmost screen that `match` accepts (no animation for the ones in between); false when none matches. */
  popTo: (match: (descriptor: ScreenDescriptor | null) => boolean) => boolean;
};
const NavContext = createContext<Nav>({push: () => {}, pop: () => {}, popToRoot: () => {}, depth: 0, pushMany: () => {}, screens: () => [], popTo: () => false});

/** Current stack navigator of the tab that renders this screen. */
export function useNav() {return useContext(NavContext);}
/** True when the screen is the visible top of the selected tab. */
export {useScreenActive};

/**
 * Native-feeling stack: pushed screens slide in from the right, lower screens stay mounted
 * so scroll position and drafts survive. The hardware back handler is registered once on mount,
 * so screens with nested state (forms, conversations) register later and take precedence.
 */
export function Stack({root, active, onDepthChange, initial, onScreens}: {root: React.ReactNode; active: boolean; onDepthChange?: (depth: number) => void; initial?: ScreenDescriptor[]; onScreens?: (screens: ScreenDescriptor[]) => void}) {
  const sequence = useRef(0);
  // 2.0.0-beta.41: screens saved by the last session (open chats) come back already in place, without the slide-in.
  const [routes, setRoutes] = useState<Route[]>(() => (initial ?? []).flatMap(descriptor => {
    const element = buildScreen(descriptor);
    return element ? [{key: ++sequence.current, element, offset: new Animated.Value(0)}] : [];
  }));
  const routesRef = useRef(routes), activeRef = useRef(active), closing = useRef(new Set<number>());
  const screensRef = useRef(onScreens); screensRef.current = onScreens;
  useEffect(() => {
    screensRef.current?.(routes.map(route => describeElement(route.element)).filter((item): item is ScreenDescriptor => !!item));
  }, [routes]);
  routesRef.current = routes; activeRef.current = active;
  const width = Dimensions.get('window').width || 400;
  const push = useCallback((element: React.ReactNode) => {
    // A focused search field must not keep the keyboard over the next screen, but a push into a hidden tab's stack
    // (a notification, a widget) must not close the keyboard the owner is typing with elsewhere.
    if (activeRef.current) Keyboard.dismiss();
    const offset = new Animated.Value(width);
    setRoutes(previous => [...previous, {key: ++sequence.current, element, offset}]);
    tween(offset, 0, 'route').start();
  }, [width]);
  const pop = useCallback(() => {
    if (activeRef.current) Keyboard.dismiss();
    const top = [...routesRef.current].reverse().find(route => !closing.current.has(route.key));
    if (!top) return;
    closing.current.add(top.key);
    tween(top.offset, width, 'routeExit').start(() => {
      closing.current.delete(top.key);
      setRoutes(previous => previous.filter(route => route.key !== top.key));
    });
  }, [width]);
  const popToRoot = useCallback(() => {closing.current.clear(); setRoutes([]);}, []);
  const pushMany = useCallback((elements: React.ReactNode[]) => {
    if (!elements.length) return;
    if (activeRef.current) Keyboard.dismiss();
    const parents = elements.slice(0, -1).map(element => ({key: ++sequence.current, element, offset: new Animated.Value(0)}));
    const offset = new Animated.Value(width), last = {key: ++sequence.current, element: elements[elements.length - 1], offset};
    setRoutes(previous => [...previous, ...parents, last]);
    tween(offset, 0, 'route').start();
  }, [width]);
  const screens = useCallback(() => routesRef.current.map(route => describeElement(route.element)), []);
  const popTo = useCallback((match: (descriptor: ScreenDescriptor | null) => boolean) => {
    const list = routesRef.current;
    let index = -1;
    for (let at = list.length - 1; at >= 0; at--) if (match(describeElement(list[at].element))) {index = at; break;}
    if (index < 0) return false;
    if (index < list.length - 1) {closing.current.clear(); setRoutes(previous => previous.slice(0, index + 1));}
    return true;
  }, []);
  // Called when the edge swipe already moved the screen off-canvas: just drop the route.
  const dismissed = useCallback((key: number) => setRoutes(previous => previous.filter(route => route.key !== key)), []);

  useEffect(() => {
    const handler = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!activeRef.current || !routesRef.current.length) return false;
      // Keyboard, sheet, viewer and segment go before the page, whichever handler was registered first (gora/back.ts).
      if (dispatchBack(Keyboard.isVisible())) return true;
      pop(); return true;
    });
    return () => handler.remove();
  }, [pop]);

  useEffect(() => onDepthChange?.(routes.length), [routes.length, onDepthChange]);
  const nav = useMemo(() => ({push, pop, popToRoot, depth: routes.length, pushMany, screens, popTo}), [push, pop, popToRoot, routes.length, pushMany, screens, popTo]);
  // The screen underneath drifts left and dims slightly while the next one slides over it.
  const under = (next?: Route) => next ? {transform: [{translateX: next.offset.interpolate({inputRange: [0, width], outputRange: [-width * .28, 0], extrapolate: 'clamp'})}], opacity: next.offset.interpolate({inputRange: [0, width], outputRange: [.85, 1], extrapolate: 'clamp'})} : null;
  return <NavContext.Provider value={nav}>
    <View style={styles.fill}>
      <ActiveContext.Provider value={active && !routes.length}><Animated.View style={[styles.fill, under(routes[0])]} {...hiddenFromReaders(!!routes.length || !active)}><ErrorBoundary scope="screen">{root}</ErrorBoundary></Animated.View></ActiveContext.Provider>
      {routes.map((route, index) => <ActiveContext.Provider key={route.key} value={active && index === routes.length - 1}>
        <RouteLayer route={route} next={routes[index + 1]} width={width} top={index === routes.length - 1} onDismissed={dismissed}/>
      </ActiveContext.Provider>)}
    </View>
  </NavContext.Provider>;
}

/** Screens under the top one (and whole hidden tabs) are not read by TalkBack nor found by UI tests: their coordinates are stale. */
export const hiddenFromReaders = (hidden: boolean) => ({accessibilityElementsHidden: hidden, importantForAccessibility: hidden ? 'no-hide-descendants' as const : 'auto' as const});

function RouteLayer({route, next, width, top, onDismissed}: {route: Route; next?: Route; width: number; top: boolean; onDismissed: (key: number) => void}) {
  return <SlideLayer route={route} next={next} width={width} top={top} onDismissed={onDismissed}/>;
}
function SlideLayer({route, next, width, top, onDismissed}: {route: Route; next?: Route; width: number; top: boolean; onDismissed: (key: number) => void}) {
  const swipe = useSwipeBack(route.offset, () => onDismissed(route.key));
  const shift = next ? Animated.add(route.offset, next.offset.interpolate({inputRange: [0, width], outputRange: [-width * .28, 0], extrapolate: 'clamp'})) : route.offset;
  return <SwipeControl.Provider value={swipe.control}>
    <Animated.View {...(top ? swipe.handlers : {})} {...hiddenFromReaders(!top)} style={[StyleSheet.absoluteFill, styles.screen, {transform: [{translateX: shift}]}]}><ErrorBoundary scope="screen" onBack={() => onDismissed(route.key)}>{route.element}</ErrorBoundary></Animated.View>
  </SwipeControl.Provider>;
}

const styles = StyleSheet.create({fill: {flex: 1}, screen: {backgroundColor: palette.bg, boxShadow: '-6px 0px 18px rgba(16,24,40,0.08)'}});
