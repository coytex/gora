import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {PixelRatio, StyleSheet, Text} from 'react-native';
jest.mock('react-native/src/private/animated/NativeAnimatedHelper', () => {
  const actual = jest.requireActual('react-native/src/private/animated/NativeAnimatedHelper');
  return {...actual, __esModule: true, default: {...actual.default, shouldUseNativeDriver: () => false}, shouldUseNativeDriver: () => false};
});
jest.mock('../../native', () => ({bridge: {}, call: jest.fn(), errorText: String, errorCode: () => ''}));
import {HairRow, titleLines} from '../HairRow';
import {Segmented, Segments, SlidingIndicator, type SegmentItem} from '../Segments';
import {Sheet, ActionSheet} from '../Sheet';
import {dockInsetFor, DOCK_INSET} from '../../tabs';
import {metrics} from '../../motion-tokens';

const mounted: renderer.ReactTestRenderer[] = [];
const mount = (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; act(() => {tree = renderer.create(element); mounted.push(tree);}); return tree;};
beforeEach(() => {jest.useFakeTimers(); jest.spyOn(PixelRatio, 'getFontScale').mockReturnValue(1);});
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount(); jest.runOnlyPendingTimers();}); jest.restoreAllMocks(); jest.useRealTimers();});
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'Text').map(node => [node.props.children].flat().join(''));
const tab = (tree: renderer.ReactTestRenderer, label: string) => tree.root.findAll(node => node.props.accessibilityRole === 'tab' && node.props.accessibilityLabel === label && typeof node.props.onPress === 'function')[0];

describe('HairRow', () => {
  it('keeps one line for the title, two when the font is large (lines)', () => {
    expect(titleLines(1, 1)).toBe(1);
    expect(titleLines(1, 1.3)).toBe(2);
    expect(titleLines(3, 1.3)).toBe(3);
    const title = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'Text' && node.props.children === 'Название')[0];
    expect(title(mount(<HairRow title="Название"/>)).props.numberOfLines).toBe(1);
    expect(title(mount(<HairRow title="Название" lines={2}/>)).props.numberOfLines).toBe(2);
    jest.spyOn(PixelRatio, 'getFontScale').mockReturnValue(1.5);
    expect(title(mount(<HairRow title="Название"/>)).props.numberOfLines).toBe(2);
  });
  it('a row that does something is a 56 dp button with the title and the line as its label; a plain row is not a button', () => {
    const press = jest.fn(), tree = mount(<HairRow icon="server" title="Сервер Gora" line="На связи" chevron onPress={press}/>);
    const row = tree.root.findAll(node => node.props.accessibilityRole === 'button')[0];
    expect(row.props.accessibilityLabel).toBe('Сервер Gora. На связи');
    act(() => {row.props.onPress();});
    expect(press).toHaveBeenCalled();
    expect(tree.root.findAll(node => node.props.name === 'server' && node.props.size === 22).length).toBe(1);
    expect(mount(<HairRow title="Просто"/>).root.findAll(node => node.props.accessibilityRole === 'button').length).toBe(0);
  });
  it('shows a value and a danger tone without a coloured tile', () => {
    const tree = mount(<HairRow icon="trash" title="Очистить" value="12" danger onPress={jest.fn()}/>);
    expect(texts(tree)).toEqual(['Очистить', '12']);
  });
});

describe('Segments and SlidingIndicator', () => {
  const items = [{id: 'chat', icon: 'chat', label: 'Чат'}, {id: 'tasks', icon: 'tasks', label: 'Задачи', badge: 2}, {id: 'project', icon: 'grid', label: 'Проект', badge: true}] as const;
  it('every segment has its own glyph, its word is its accessibility label, and selection is reported', () => {
    const change = jest.fn(), tree = mount(<Segments items={items.map(item => ({...item}))} value="tasks" onChange={change}/>);
    expect(tab(tree, 'Чат').props.accessibilityState.selected).toBe(false);
    expect(tab(tree, 'Задачи: 2').props.accessibilityState.selected).toBe(true);
    act(() => {tab(tree, 'Чат').props.onPress();});
    expect(change).toHaveBeenCalledWith('chat');
    const glyphs = tree.root.findAll(node => typeof node.props.name === 'string' && node.props.size === 20).map(node => node.props.name);
    expect(new Set(glyphs).size).toBe(glyphs.length);
  });
  const five = () => [{id: 'chat', icon: 'tab-chat', label: 'Чат'}, {id: 'tasks', icon: 'tab-tasks', label: 'Задачи', badge: 2}, {id: 'preview', icon: 'tab-preview', label: 'Превью'}, {id: 'changes', icon: 'tab-changes', label: 'Изменения'}, {id: 'project', icon: 'tab-project', label: 'Проект'}] as const as unknown as SegmentItem<string>[];
  it('is a 40 dp pill track: the active segment shows glyph and word, the others glyphs only; after measuring the active one is wider', () => {
    const tree = mount(<Segments items={five()} value="tasks" onChange={jest.fn()}/>);
    const track = tree.root.findAll(node => node.props.accessibilityRole === 'tablist')[0];
    expect(StyleSheet.flatten(track.props.style).height).toBe(40);
    expect(texts(tree)).toEqual(['Задачи']);
    act(() => {track.props.onLayout({nativeEvent: {layout: {x: 0, y: 0, width: 328, height: 44}}});});
    const widths = () => tree.root.findAll(node => typeof node.type === 'string' && node.props.accessibilityRole === undefined).map(node => StyleSheet.flatten(node.props.style)).filter(style => style && style.height === 34 && typeof style.width === 'number').map(style => style.width as number);
    const [chat, tasks, preview, changes, project] = widths();
    expect(tasks).toBeGreaterThan(chat);
    expect(chat).toBeCloseTo(project, 0);
    expect(preview).toBeCloseTo(changes, 0);
    expect(chat + tasks + preview + changes + project).toBeCloseTo(322, 0);
    expect(chat).toBeGreaterThanOrEqual(44);
    act(() => {tab(tree, 'Чат').props.onPress();});
    act(() => {tree.update(<Segments items={five()} value='chat' onChange={jest.fn()}/>);});
    act(() => {jest.advanceTimersByTime(30);}); act(() => {jest.advanceTimersByTime(1500);});
    expect(texts(tree)).toContain('Чат');
    const [c2, t2] = widths();
    expect(c2).toBeGreaterThan(t2);
  });
  it('the indicator appears at the first measurement without travelling, then moves to the new slot', () => {
    const slots = [{x: 0, width: 100}, {x: 100, width: 100}];
    const tree = mount(<SlidingIndicator slots={slots} index={0}/>);
    const translate = () => {
      const view = tree.root.findAll(node => Array.isArray(node.props.style) && node.props.style.some((entry: {transform?: unknown}) => entry && entry.transform))[0];
      const transform = (view.props.style as {transform?: {translateX?: {__getValue(): number}}[]}[]).find(entry => entry && entry.transform)!.transform!;
      return transform[0].translateX!.__getValue();
    };
    expect(translate()).toBe(0);
    act(() => {tree.update(<SlidingIndicator slots={slots} index={1}/>);});
    act(() => {jest.advanceTimersByTime(30);});
    expect(translate()).toBeGreaterThan(0);
    act(() => {jest.advanceTimersByTime(1500);});
    expect(translate()).toBeCloseTo(100, 0);
  });
  it('draws nothing until the slot is measured', () => {
    expect(mount(<SlidingIndicator slots={[undefined]} index={0}/>).toJSON()).toBeNull();
  });
  it('Segmented selects, and at 1.3× font with three or more options turns into scrolling chips', () => {
    const change = jest.fn(), options = [{value: 'a', label: 'Активные', count: 3}, {value: 'b', label: 'Ждут'}, {value: 'c', label: 'Готово'}];
    const tree = mount(<Segmented options={options} value="a" onChange={change}/>);
    act(() => {tab(tree, 'Ждут').props.onPress();});
    expect(change).toHaveBeenCalledWith('b');
    jest.spyOn(PixelRatio, 'getFontScale').mockReturnValue(1.5);
    const large = mount(<Segmented options={options} value="a" onChange={change}/>);
    expect(large.root.findAll(node => node.props.accessibilityRole === 'tab').length).toBe(0);
    expect(large.root.findAll(node => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === 'Ждут').length).toBeGreaterThan(0);
  });
});

describe('Sheet and ActionSheet', () => {
  it('shows nothing while closed, the title and body while open, and closes by the close button and by a row', () => {
    const close = jest.fn(), row = jest.fn();
    expect(mount(<Sheet visible={false} onClose={close} title="Заголовок"><Text>тело</Text></Sheet>).toJSON()).toBeNull();
    const tree = mount(<ActionSheet visible onClose={close} title="Задача" actions={[{label: 'Остановить', icon: 'stop', onPress: row}, {label: 'Недоступно', disabled: true, onPress: jest.fn()}]}/>);
    expect(texts(tree)).toEqual(expect.arrayContaining(['Задача', 'Остановить', 'Недоступно']));
    act(() => {tree.root.findAll(node => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === 'Остановить')[0].props.onPress();});
    expect(close).toHaveBeenCalled();
    expect(row).toHaveBeenCalled();
  });
});

describe('dockInset', () => {
  it('is 52 dp while the pill shows and nothing without it: one number for every tab', () => {
    expect(DOCK_INSET).toBe(52);
    expect(metrics.dockInset).toBe(52);
    expect(dockInsetFor(0)).toBe(0);
    expect(dockInsetFor(180)).toBe(52);
  });
});
