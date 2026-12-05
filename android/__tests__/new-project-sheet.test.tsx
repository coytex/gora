/** 2.0.0-beta.38 «Новый проект» sheet: empty and from Git through projects.createNew; the server's Russian error is shown in place. */
import React from 'react';
import renderer, {act, type ReactTestInstance} from 'react-test-renderer';
import {Text, TextInput} from 'react-native';

const mockCall = jest.fn();
jest.mock('../src/native', () => {
  const actual = jest.requireActual('../src/native');
  return {...actual, call: (...args: unknown[]) => mockCall(...args)};
});
import {NewProjectSheet} from '../src/screens/NewProjectSheet';

const done = {opId: 'op', status: 'done', project: {id: 'p1', name: 'Сайт', path: '/w/sait'}, path: '/w/sait', folderName: 'sait'};
const texts = (node: ReactTestInstance) => node.findAllByType(Text).map(item => [].concat(item.props.children).join(''));
function pressable(root: ReactTestInstance, label: string): ReactTestInstance {
  const text = root.findAllByType(Text).find(item => [].concat(item.props.children).join('') === label);
  if (!text) throw new Error(`no «${label}» in ${JSON.stringify(texts(root))}`);
  let node: ReactTestInstance | null = text;
  while (node && typeof node.props.onPress !== 'function') node = node.parent;
  return node!;
}
const input = (root: ReactTestInstance, label: string) => root.findAllByType(TextInput).find(node => node.props.accessibilityLabel === label || node.props.placeholder === label)!;

describe('«Новый проект» sheet', () => {
  beforeEach(() => {jest.useFakeTimers(); mockCall.mockReset();});
  afterEach(() => jest.useRealTimers());

  it('«Пустой»: shows the folder it will make, creates and hands the project back', async () => {
    mockCall.mockImplementation(async (procedure: string) => procedure === 'projects.newProjectTarget' ? {folderName: 'sait', path: '/w/sait', rootLabel: 'Проекты', exists: false, error: null} : done);
    const onReady = jest.fn(), onClose = jest.fn();
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {tree = renderer.create(<NewProjectSheet visible onClose={onClose} onReady={onReady}/>);});
    await act(async () => {input(tree.root, 'Например, Сайт студии').props.onChangeText('Сайт');});
    await act(async () => {jest.advanceTimersByTime(350);});
    expect(texts(tree.root)).toContain('Папка: Проекты/sait');
    await act(async () => {pressable(tree.root, 'Создать').props.onPress();});
    expect(mockCall).toHaveBeenCalledWith('projects.createNew', {name: 'Сайт', source: {kind: 'empty'}, waitMs: 8000}, true);
    expect(onReady).toHaveBeenCalledWith(done, true);
    expect(onClose).toHaveBeenCalled();
    act(() => tree.unmount());
  });

  it('«Из Git»: a refused address shows the server\'s message', async () => {
    mockCall.mockRejectedValue(Object.assign(new Error('Адрес репозитория не похож на git: https://x'), {code: 'HTTP_400'}));
    const onReady = jest.fn();
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {tree = renderer.create(<NewProjectSheet visible onClose={jest.fn()} onReady={onReady}/>);});
    await act(async () => {pressable(tree.root, 'Из Git').props.onPress();});
    await act(async () => {input(tree.root, 'https://github.com/владелец/проект.git').props.onChangeText('https://example.test/a/b.git');});
    await act(async () => {pressable(tree.root, 'Создать').props.onPress();});
    expect(mockCall).toHaveBeenCalledWith('projects.createNew', {source: {kind: 'git', url: 'https://example.test/a/b.git'}, waitMs: 8000}, true);
    expect(texts(tree.root)).toContain('Адрес репозитория не похож на git: https://x');
    expect(onReady).not.toHaveBeenCalled();
    act(() => tree.unmount());
  });
});
