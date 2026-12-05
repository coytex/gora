/** Composer chips: a failed upload is a red chip that says why and offers «Повторить»; a running one shows progress; every one can be removed. */
import React from 'react';
import renderer, {act, type ReactTestInstance} from 'react-test-renderer';
import {Text} from 'react-native';

jest.mock('../../api', () => ({useResource: () => ({data: null, loading: false, error: ''})}));
jest.mock('../../gora/files', () => ({fm: {roots: () => 'r', list: () => 'l'}, parentOf: (path: string) => path}));
jest.mock('../../native', () => ({errorText: String, failureText: String, Native: {haptic: jest.fn()}}));
import {AttachChips} from '../AttachSheet';
import type {Attachment} from '../../gora/attachments';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const item = (over: Partial<Attachment>): Attachment => ({id: 'p1', name: 'note.txt', size: 2048, mime: 'text/plain', state: 'uploading', sent: 0, path: null, error: null, ...over});
const texts = (node: ReactTestInstance) => node.findAllByType(Text).map(entry => [entry.props.children].flat(5).filter(x => typeof x === 'string').join(''));
const render = async (items: Attachment[], onRetry = jest.fn(), onRemove = jest.fn()) => {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {tree = renderer.create(<AttachChips items={items} onRetry={onRetry} onRemove={onRemove}/>);});
  return {tree, onRetry, onRemove};
};
const byLabel = (tree: renderer.ReactTestRenderer, label: string) => tree.root.findAll(node => node.props.accessibilityLabel === label && typeof node.props.onPress === 'function')[0];

describe('AttachChips', () => {
  it('shows a failed upload with the reason and a «Повторить» button that retries by the same id', async () => {
    const {tree, onRetry} = await render([item({state: 'failed', error: 'Сервер не принял файл. Нажмите «Повторить».'})]);
    expect(texts(tree.root)).toEqual(expect.arrayContaining(['note.txt', 'Сервер не принял файл. Нажмите «Повторить».', 'Повторить']));
    await act(async () => {byLabel(tree, 'Повторить загрузку note.txt').props.onPress();});
    expect(onRetry).toHaveBeenCalledWith('p1');
  });
  it('shows a finished chip with its size and no retry', async () => {
    const {tree} = await render([item({state: 'done', path: '/srv/x/note.txt'})]);
    expect(texts(tree.root)).toContain('2 КБ');
    expect(byLabel(tree, 'Повторить загрузку note.txt')).toBeUndefined();
  });
  it('removes a chip by its id', async () => {
    const {tree, onRemove} = await render([item({})]);
    await act(async () => {byLabel(tree, 'Убрать note.txt').props.onPress();});
    expect(onRemove).toHaveBeenCalledWith('p1');
  });
});

describe('AttachChips, a file that cannot be retried', () => {
  it('offers only «Убрать» when the phone file is gone, and keeps the chip text short', async () => {
    const {uploadErrorText} = jest.requireActual('../../gora/attachments') as typeof import('../../gora/attachments');
    const {tree} = await render([item({state: 'failed', error: uploadErrorText('FILE_CHANGED'), retryable: false})]);
    expect(texts(tree.root)).toContain('Файл недоступен');
    expect(texts(tree.root)).not.toContain('Повторить');
    expect(byLabel(tree, 'Повторить загрузку note.txt')).toBeUndefined();
    expect(byLabel(tree, 'Убрать note.txt')).toBeDefined();
  });
});
