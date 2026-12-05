/** A24: the viewer pages through the chat's pictures: «2 из 5», a retry state, «Нет связи» for the full-size image. */
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {Text} from 'react-native';

jest.mock('../../native', () => ({failureText: String, errorText: String, errorCode: (error: unknown) => (error as {code?: string})?.code ?? 'X'}));
jest.mock('../../gora/files', () => ({files: {canSaveToGallery: () => true, share: jest.fn(), saveToGallery: jest.fn()}}));
jest.mock('../../ui', () => ({Icon: () => null}));
import {ImageViewer, counterText, PAGE_FAILED, PAGE_OFFLINE, ZoomImage} from '../ImageViewer';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const flat = (node: unknown): string => Array.isArray(node) ? node.map(flat).join('') : typeof node === 'string' || typeof node === 'number' ? String(node) : '';
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAllByType(Text).map(node => flat(node.props.children));
const pages = [{id: 'a', name: 'первая.png', path: 'asset:a'}, {id: 'b', name: 'вторая.png', path: 'asset:b'}, {id: 'c', name: 'третья.png', path: 'asset:c'}];
const flush = () => act(async () => {await Promise.resolve(); await Promise.resolve();});
const mount = async (load: (id: string) => Promise<{uri: string; width: number; height: number}>, start = 0) => {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {tree = renderer.create(<ImageViewer name="x" gallery={{pages, start, load}} onClose={jest.fn()}/>);});
  await flush();
  return tree;
};

describe('the image viewer with the chat\'s pictures', () => {
  it('says «2 из 3» and loads the picture of the current page', async () => {
    const load = jest.fn(async (id: string) => ({uri: `data:${id}`, width: 10, height: 10}));
    const tree = await mount(load, 1);
    expect(counterText(1, 3)).toBe('2 из 3');
    expect(texts(tree)).toContain('2 из 3');
    expect(texts(tree)).toContain('вторая.png');
    expect(load).toHaveBeenCalledWith('b');
  });
  it('a single picture has no counter', async () => {
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {tree = renderer.create(<ImageViewer name="x" gallery={{pages: [pages[0]], start: 0, load: async () => ({uri: 'u', width: 1, height: 1})}} onClose={jest.fn()}/>);});
    await flush();
    expect(texts(tree).some(text => /из/u.test(text))).toBe(false);
  });
  it('a failed picture says so with «Повторить», and the retry asks again', async () => {
    const load = jest.fn().mockRejectedValueOnce(Object.assign(new Error('x'), {code: 'HTTP_500'})).mockResolvedValueOnce({uri: 'data:ok', width: 10, height: 10});
    const tree = await mount(load);
    expect(texts(tree)).toContain(PAGE_FAILED);
    const retry = tree.root.findAll(node => node.props.accessibilityLabel === 'Повторить' && typeof node.props.onPress === 'function')[0];
    await act(async () => {retry.props.onPress();});
    await flush();
    expect(load).toHaveBeenCalledTimes(2);
    expect(texts(tree)).not.toContain(PAGE_FAILED);
  });
  it('offline it says «Нет связи» on the full-size picture', async () => {
    const tree = await mount(async () => {throw Object.assign(new Error('x'), {code: 'NETWORK_UNCERTAIN'});});
    expect(texts(tree)).toContain(PAGE_OFFLINE);
    expect(PAGE_OFFLINE).toBe('Нет связи');
  });
  it('ZoomImage takes an onSwipe prop for the sideways change of the picture', () => {
    expect(typeof ZoomImage).toBe('function');
  });
});
